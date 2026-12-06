# 🎫 v4 — Local Intelligence, Native Acceleration & Hygiene

> **Status**: Active v4 register (replaces the historical 751-line R17b/R18 register archived at `.agents/archive/ticket-plan-r17-r18-2026-10-14.md`).
> **Frozen IDs**: `T-501`–`T-516` (do not reuse retired IDs).
> **Gate legend**: `U` = unit tests · `F` = full gate (`bun test --timeout 20000` + `bunx tsc --noEmit` + `bun run build`) · `N` = docs/spec only.
> **Constraints**: 100% local, zero-daemon (ADR-001); competition attribution lives solely in [`docs/research/musememory-comparison.html`](../../docs/research/musememory-comparison.html); never touch `.memory/**`.

---

## Register Summary

| ID | Title | Priority | Wave | Status | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `T-501` | Fix the global CLI SQLite bind crash | P0 | Wave 1 code | DONE (landed via #628) | F |
| `T-502` | Adversarial resilience metrics in the eval harness | P1 | Backlog | DONE (landed via #629) | F |
| `T-503` | Pre-filter candidate pool expansion | P1 | Backlog | DONE (landed via #629) | F |
| `T-504` | Query filter-token sanitization, `--expired`, and historical `--as-of` | P1 | Backlog | DONE (landed via #629) | F |
| `T-505` | Open Knowledge Format (OKF v0.2) export/import | P2 | Backlog | DONE (landed via #630) | F |
| `T-506` | Expiry policy presets and confidence/provenance matchers | P2 | Backlog | DONE (landed via #630) | F |
| `T-507` | Per-hit verifiable receipts and incremental restore | P2 | Backlog | DONE (landed via #631) | F |
| `T-508` | `UserPromptSubmit` auto-recall and TTY-only `autoSave` consent | P2 | Backlog | DONE (landed via #631) | F |
| `T-509` | Opt-in `PostToolUse` narration | P3 | Backlog | DONE (landed via #631) | U |
| `T-510` | OTel span bridge and deterministic daily summary | P2 | Backlog | DONE (landed via #631) | F |
| `T-511` | Hybrid Rust native core (phase 1) | P1 | Wave 2 | DONE (scaffold landed via #627; local parity verified 2026-12-06) | F + native CI |
| `T-512` | Lightweight project-selector widget | P2 | Wave 2 (phase 1 + phase 2) | DONE (Phase 1 landed via #627; Phase 2 landed via #632) | F |
| `T-513` | Opt-in LLM adapter | P1 | Wave 2 | DONE (landed via #627) | F |
| `T-514` | Docker reference and runtime image refresh | P1 | Wave 1 | DONE (landed via #626) | F (static) + Docker |
| `T-515` | Archive and project-directory cleanup | P0 | Wave 1 | DONE (landed via #626) | F |
| `T-516` | Competition-attribution ledger and active-surface scrub | P0 | Wave 1 | DONE (landed via #626) | F |

---

### `T-501` — Fix the global CLI SQLite bind crash

- **Priority**: P0 · **Status**: `DONE (landed via #628)` · **Wave**: Wave 1 code
- **Why**: `memory context`, `memory search`, `memory current get`, and MCP `get_context` can fail with `TypeError: Provided value cannot be bound to SQLite parameter 1` from `recordAccess -> getMemoryById`. The memory tool is unusable in that state.
- **Exact scope**:
  - Reproduce against the built `dist/index.js` and the MCP server path.
  - Audit every `getMemoryById`/`recordAccess` call for non-scalar arguments (`undefined`, object, array, number-vs-string).
  - Make the boundary reject invalid ids with a typed error or a safe no-op; never let a raw SQLite bind exception escape.
  - Check stale `dist/` vs `src/` drift; rebuild `dist/`.
  - Files: `src/store.ts`, `src/store/*`, `src/sqlite.ts`, `src/mcp/dispatch/*`, `src/mcp.ts` if still present, `bin/musememory.ts`.
- **Out of scope**: schema migrations or changing valid string ID formats.
- **Acceptance criteria**:
  - `test/global_cli_bind.test.ts` (or nearest existing suite) reproduces the failure with a non-string id and asserts the typed/safe behavior.
  - The same test passes against a fresh `MEMORY_DIR` temp dir and against a copied real store.
  - `bun run build` produces a `dist/index.js` that no longer throws on `memory context` / `memory search`.
  - No raw SQLite message in CLI output.
- **Gate**: `F`.
- **Dependencies / risks**: None; stale global `dist/` binaries on workstations can mask fixes if not rebuilt.
- **Evidence**: Landed via PR #628 (squash `3db4dfd`, head `4a1483d`, 7/7 checks). Root cause was twofold: `node:sqlite` rejects `undefined` parameters where `bun:sqlite` treats them as `NULL`, and legacy YAML mirrors missing a string `id` reached `recordAccess -> getMemoryById`; a stale global install also carried the old `list()` sweep. Guards now cover SQLite scalar readers (`getMemoryById`, `getMemoriesByIds`, idempotency/hash/conflict lookups, sidecars), YAML parsing (`getFromYaml` requires a non-empty string `id`), access telemetry (`recordAccess` no-ops and never lets a lookup error escape), read/reconciliation paths, wikilinks, retrieval engine, and MCP `parseRequiredId` validation. `test/global_cli_bind.test.ts` covers non-string/empty IDs, a fresh temp store with malformed YAML, a copied store, and the built `dist/index.js` under Node CLI + MCP stdio; CI now pins Node 24 and reruns the file after Build so the Node driver path is exercised. Verified: `2096 pass / 0 fail / 12275 assertions / 309 files`, `typecheck`, `build`, `docs:check`, `claims:check`, `cli:check`, `changelog:check`, `attribution:check`, secret scan zero leaks. `bun run check:landed` on `dev`: `HEAD 3db4dfd is an ancestor of origin/dev`.

---

### `T-502` — Adversarial resilience metrics in the eval harness

- **Priority**: P1 · **Status**: `DONE (landed via #629)` · **Wave**: Backlog
- **Why**: correctness claims must include leakage, staleness, and poisoning exposure, not only recall@k.
- **Exact scope**:
  - Extend `gradeRecallSet` in `src/quality/eval.ts` with `stale_exposure`, `poison_exposure`, `foreign_exposure`, `retrieved_tokens`, and paired bootstrap confidence intervals.
  - Fixture: one clean store + one adversarial store with deterministic markers for stale, poisoned, and cross-project entries.
  - `must_not_return` markers; a hit is exposure. Zero on clean, >0 on adversarial.
- **Out of scope**: modifying default retrieval scoring weights or altering the frozen golden fixture corpus.
- **Acceptance criteria**: new tests in `test/recall-eval.test.ts`; JSON output includes the axes; clean fixture = 0; each adversarial marker trips exactly its axis.
- **Gate**: `F`.
- **Dependencies / risks**: Keep runtime bounded under `bun test --timeout 20000`.
- **Evidence**: Implemented on `feat/v4-retrieval-eval` (PR #629, commits `3e613f8` + docs). `gradeRecallSet` now returns `stale_exposure`, `poison_exposure`, `foreign_exposure`, `retrieved_tokens`, `confidence_intervals` (recall/axes/tokens) and `paired_bootstrap` deltas when a `baseline` grade is supplied; `bootstrapConfidenceInterval` / `pairedBootstrapConfidenceInterval` are deterministic (seeded) and exported. `GoldenQuery.must_not_return` declares per-axis markers and optional `project` scope; any top-k marker hit counts as exposure and `exposureTolerance` (default 0) gates `passed`. Added `test/fixtures/adversarial/fixtures.json` (5 clean entries / 3 clean queries; 3 adversarial entries / 3 adversarial queries) without touching the frozen corpus hash, and forwarded the fields through `src/benchmark/suite.ts` + `scripts/benchmark-retrieval.ts`. `test/recall-eval.test.ts` proves clean exposure is 0, each adversarial marker trips only its own axis, paired CIs are positive, and JSON includes every axis. Verified: targeted T-502/T-503/T-504 files `11 pass / 0 fail / 138 assertions`; full suite `2104 pass / 0 fail / 12400 assertions / 311 files`; `bun run typecheck`.

---

### `T-503` — Pre-filter candidate pool expansion

- **Priority**: P1 · **Status**: `DONE (landed via #629)` · **Wave**: Backlog
- **Why**: date/confidence/status post-filters currently slice the candidate list too early, producing "timeline amnesia".
- **Exact scope**:
  - `src/retrieval/candidates.ts` already over-fetches: `PREFILTER_OVERFETCH_MULTIPLIER = 20`, `PREFILTER_MIN_CANDIDATES = 200`. **Do not add a smaller 4x/40 helper and do not lower these constants** — that would regress the existing union/prefilter path.
  - Find the actual early-slice: the temporal/confidence/status/expiry gate path that applies `limit` before filtering, in `hybridSearch` and/or `queryContext`. Replace the early slice with the existing bounded over-fetch helper (or a sibling helper that reuses the same constants) and apply the filters to the wider pool. Keep the final `limit` and token budget authoritative.
  - If the existing 20x/200 pool is already used on that path, convert to a verification-and-test ticket: prove the behavior, add the regression test, and record the finding.
- **Out of scope**: changing default scoring or the `vec`/`fusion` default (ADR-014).
- **Acceptance criteria**: a test store with 100 newer irrelevant entries and 5 older matching entries returns the older matches when a date/status filter is active; no duplicate work; p50 regression < 10% on the existing benchmark.
- **Gate**: `F`.
- **Dependencies / risks**: Respect ADR-014 defaults.
- **Evidence**: Verification finding — the early slice did not reproduce. `src/retrieval/candidates.ts` already exports `PREFILTER_OVERFETCH_MULTIPLIER = 20` and `PREFILTER_MIN_CANDIDATES = 200`, and the temporal/status/expiry gate path in `queryContext` already filters the wider pool before the final `limit`; no production code changed and no constants were lowered. Added `test/t503_prefilter_pool.test.ts` (3 tests) pinning it: 100 newer entries + 5 older matches return all 5 older ids under an `as_of` filter on both the full-store and opt-in prefilter paths; under `status: "confirmed"` against 100 newer candidates; and through `hybridSearch` on default vec, union, and additive scoring against 100 newer superseded rows. `collectUnionCandidates` surfaces all 105 entries with no duplicates, proving the window is not clipped to 40. Because the diff is test-only, there is no p50 delta; the ADR-014 defaults and scoring are untouched. Verified in the same PR #629 gate (`2104 pass / 0 fail / 12400 assertions / 311 files`).

---

### `T-504` — Query filter-token sanitization, `--expired`, and historical `--as-of`

- **Priority**: P1 · **Status**: `DONE (landed via #629)` · **Wave**: Backlog
- **Why**: leading `#` filter syntax is misread as a search token; expired beliefs vanish from historical reconstruction.
- **Exact scope**:
  - Sanitize leading `#` tokens in search queries unless the token is a known language token (`C#`, `F#`) or an intentional tag.
  - Add `--expired` recall mode with an `[EXPIRED]` label; never mix expired rows into the default result set.
  - Make `--as-of <time>` reconstruct beliefs valid at that time even if they expired later.
  - Wire CLI + MCP schema fields compatibly.
- **Out of scope**: changing default non-`--expired` recall output or breaking `claims:check`.
- **Acceptance criteria**: tests for `C#`/`F#` preservation, `#foo` stripping, expired labeling, and as-of reconstruction across a later expiry.
- **Gate**: `F`.
- **Dependencies / risks**: Must run `bun run claims:generate` if CLI flags or MCP schemas change.
- **Evidence**: Implemented on `feat/v4-retrieval-eval` (PR #629, commit `f5cc7ad`). `src/retrieval/query_sanitize.ts` adds `sanitizeSearchQuery` / `isKnownHashLanguageToken`; `tokenize` recognizes `C#`/`F#` as single tokens; `buildSafeFtsQuery` and `queryContext` share the sanitizer, and explicit `options.tags` count as intentional tags. `isExpired` now evaluates `expired_at`/`expires_at` against a supplied clock; `evaluateAsOf` reconstructs a belief retired by expiry as valid before that expiry; `sortCandidates`/`computeFactors` apply a historical status instead of the expired penalty when `as_of` precedes expiration; `RetrievalEngine` skips tree/hybrid index modes for `as_of` and labels expired hits. CLI `recall`/`search`/`context` gained `--expired` and `--as-of`; MCP `get_context`/`search`/`memory_recall` gained `include_expired` (and `memory_recall` `as_of`), serialized with `[EXPIRED]`. Tests in `test/t504_query_sanitize_expired_asof.test.ts` cover C#/F# preservation, `#foo` stripping, intentional tags, default exclusion vs. `--expired` inclusion, labels in markdown/tiered/CLI/MCP output, and as-of reconstruction at t1 vs. exclusion at t3. Review fixed two test-only bugs (wrong hardcoded type badge; CLI store-layout mismatch). Verified: `2104 pass / 0 fail / 12400 assertions / 311 files`; `typecheck`; `claims`/`cli`/`docs`/`changelog`/`attribution` checks.

---

### `T-505` — Open Knowledge Format (OKF v0.2) export/import

- **Priority**: P2 · **Status**: `DONE (landed via #630)` · **Wave**: Backlog
- **Why**: portable, Git-friendly memory bundles with a round-trip contract.
- **Exact scope**:
  - `memory export --okf <dir> [--split auto|file|type]`.
  - `memory migrate okf <dir> [--dry-run]`.
  - Layout: `<bundle>/memories/<type>/<slug>.md`; stacked `<type>.md` with `<!-- okf-entry -->` escaping when a type exceeds 50 entries; `x_muse` round-trip frontmatter; `daily-summaries/`, `sessions/`, `metrics/overview.md`.
  - Bounded import: 50 MB/file, 64 MB/bundle, 10k files, depth 32; `memories/` subtree only; path traversal blocked; dry-run writes nothing.
- **Out of scope**: cloud bundle sync or altering `.memory/memories/*.yaml` format.
- **Acceptance criteria**: 100-entry round-trip preserves content and metadata; escaping is bijective; traversal and size-limit tests fail closed; dry-run receipt `{would_import, skipped, failed}`.
- **Gate**: `F`.
- **Dependencies / risks**: Vibeguard secret scan must still run on imported entries; regenerate `claims.json` / `cli-reference.md` on CLI changes.
- **Evidence**: Implemented on `feat/v4-okf-policy` (commit `9aa6653`); landed via PR #630 (head `ab0c873`, squash `2873210`). Added `src/okf.ts`, `memory export --okf <dir> [--split auto|file|type]` (`src/cli/lifecycle.ts`), and `memory migrate okf <dir> [--dry-run]` (`src/cli/ecosystem.ts`, `src/cli.ts`). Exports `<bundle>/memories/<type>/<slug>.md` (switching to stacked `<type>.md` with bijective `escapeOkfBody`/`unescapeOkfBody` for `<!-- okf-entry -->` when a type exceeds 50 entries), preserves `MemoryEntry` fields via `x_muse` frontmatter, and includes `daily-summaries/`, `sessions/`, and `metrics/overview.md` when present. Bounded import walks only `memories/` under 50 MB/file, 64 MB/bundle, 10k files, and depth 32 limits, blocks symlink/path traversal, validates schemas, runs Vibeguard `scanSecrets` before persistence, and supports zero-write `--dry-run` returning `{would_import, skipped, failed}`. Covered by `test/t505_okf.test.ts` (7 pass / 1582 assertions: bijective escaping, auto/file/type splits, 100-entry round-trip, auxiliary exports & subtree isolation, dry-run & Vibeguard rejection, traversal & limit fail-closed checks, CLI E2E). Full gate: `2116 pass / 0 fail / 14050 assertions / 313 files`, `typecheck`, `build`, `docs:check`, `claims:check`, `cli:check`, `attribution:check`, `scan-secrets src` zero leaks.

---

### `T-506` — Expiry policy presets and confidence/provenance matchers

- **Priority**: P2 · **Status**: `DONE (landed via #630)` · **Wave**: Backlog
- **Why**: policy ergonomics without weakening first-match-wins or pinned exemptions.
- **Exact scope**:
  - Extend `src/retention/expiry_policy.ts` with `confidence_below` and `provenance` matchers.
  - Add `conservative`, `balanced`, `aggressive` presets.
  - Add `memory policy show` and `memory policy apply-preset <name> [--dry-run]`.
  - Preserve YAML compatibility and `pin`/first-match-wins semantics.
- **Out of scope**: auto-deleting pinned or timeless constraints.
- **Acceptance criteria**: fixture policies match only intended entries; presets are diffable; dry-run makes zero writes; existing expiry tests unchanged.
- **Gate**: `F`.
- **Dependencies / risks**: Regenerate CLI reference if new subcommands are added.
- **Evidence**: Implemented on `feat/v4-okf-policy`; landed via PR #630 (head `ab0c873`, squash `2873210`). Extended `src/retention/expiry_policy.ts` with `confidence_below` and `provenance` (`channel`, `agent`, `prompt_hash`, `source` or string/array shorthand) matchers, `conservative`/`balanced`/`aggressive` presets (`EXPIRY_POLICY_PRESETS`), deterministic `serializeExpiryPolicyYaml`, `diffExpiryPolicies`, `resolveActiveExpiryPolicy`, and `applyExpiryPolicyPreset`, preserving YAML compatibility, first-match-wins ordering, and unconditional exemption of pinned entries and timeless constraints; wired `provenance`/`confidence` into `src/store/propose.ts` custom policy evaluation and added `policy_apply` to `AuditOperation` (`src/types.ts`). Added `memory policy show [--json]` and `memory policy apply-preset <name> [--dry-run] [--json]` (`src/cli/policy.ts`, `src/cli.ts`), regenerated `claims.json` / `docs/cli-reference.md`, and added `CHANGELOG.md` entries. Covered by `test/t506_expiry_presets.test.ts` (5 pass, including a write-time `confidence_below` regression proving `propose()` persists caller confidence and applies the policy TTL) plus unchanged `test/expiry_policy_yaml.test.ts`, `test/per_type_expiry.test.ts`, `test/stamped_expiry.test.ts`, and `test/expired_parity.test.ts` (`23 pass / 0 fail / 174 assertions` across all 5 expiry suites). Full gate: `2116 pass / 0 fail / 14050 assertions / 313 files`, `typecheck`, `build`, `docs:check`, `claims:check`, `cli:check`, `attribution:check`, `scan-secrets src` zero leaks.

---

### `T-507` — Per-hit verifiable receipts and incremental restore

- **Priority**: P2 · **Status**: `DONE (landed via #631)` · **Wave**: Backlog
- **Why**: every served hit should carry a content hash and audit handle; restore should be idempotent.
- **Exact scope**:
  - Add `content_hash`, `audit_seq`, and optional `merkle_proof` handles to recall hit serialization, additively (no breaking shape change).
  - Add `memory restore --from-mirror` with `{ skipped, restored, failed }`, rebuilding only missing DB/index rows from `.memory/memories/*.yaml`.
  - Never overwrite intact rows; fail loud on corrupt YAML.
- **Out of scope**: breaking existing MCP `structuredContent` output schemas.
- **Acceptance criteria**: receipts match stored hashes; restore twice yields `skipped == total` on the second run; one corrupt file reports `failed` without aborting the rest.
- **Gate**: `F`.
- **Dependencies / risks**: Must preserve `0600`/`0700` store permissions and tombstone guards (`storage/memory-writes.ts`).
- **Evidence**: Implemented on `feat/v4-receipts-hooks` (`884a0b8`). Added monotonic `seq` tracking + `getAuditReceipts` (`src/audit.ts`, `src/types.ts`), shared `src/retrieval/receipts.ts`, additive `content_hash`, `audit_seq`, and optional `merkle_proof` serialization across MCP (`search`, `memory_recall`, `get_context`, `memory_ranked_retrieval`) and CLI (`recall`, `search`, `context`), and `restoreFromMirror` (`src/store/lifecycle.ts`, `memory restore --from-mirror [--json]`, `StoreOptions.skipHydrate`) preserving `0600`/`0700` permissions and tombstone guards while failing loud on corrupt YAML without aborting the rest. Covered by `test/t507_receipts_restore.test.ts` (4 pass). Landed via PR #631 (squash `d9ba4c0`, head `6caa607`, 7/7 checks); independent gate: 2,134 pass / 0 fail / 14,213 assertions / 317 files, with typecheck, build, docs, claims, CLI, changelog, attribution, and the retrieval benchmark green.

---

### `T-508` — `UserPromptSubmit` auto-recall and TTY-only `autoSave` consent

- **Priority**: P2 · **Status**: `DONE (landed via #631)` · **Wave**: Backlog
- **Why**: per-turn recall without letting an agent silently enable saving.
- **Exact scope**:
  - Add `UserPromptSubmit` to `src/hooks/pack.ts`; inject top hits inside a fenced `<memory-context>` block; strip/escape injection markup; skip trivial prompts.
  - Add `autoSave: true | false | pending` alongside settings; only an interactive TTY may answer the consent prompt.
  - `MUSE_AUTO_SAVE=0` cannot be overridden by repo config; MCP tools cannot set `true`.
- **Out of scope**: allowing non-interactive agents or MCP callers to flip `autoSave` to `true`.
- **Acceptance criteria**: hook output is fenced and escaped; pending state blocks auto-save; non-TTY never flips to true; tests cover all three states.
- **Gate**: `F`.
- **Dependencies / risks**: Must honor ADR-006 (harness opt-in) and `src/security/fencing.ts`.
- **Evidence**: Implemented on `feat/v4-receipts-hooks` (`9f56cd4`). Added `src/security/fencing.ts` (`wrapMemoryContext`, `sanitizeMemoryContextContent`), `UserPromptSubmit` in `src/hooks/pack.ts` (`memory hooks user-prompt-submit` / `consent`), `autoSave: true | false | "pending"` (default `"pending"`) in settings schema/defaults/loader with `resolveAutoSaveState` (`MUSE_AUTO_SAVE=0` override immunity, `pending`/`false` blocking PostToolUse/Stop auto-save, `promptAutoSaveConsent` TTY-only gate, and `containsAutoSaveTrue` rejection in MCP `memory_settings_set`). Covered by `test/t508_user_prompt_submit_autosave.test.ts` (7 pass) and updated `test/hooks.test.ts` (16 pass). Landed via PR #631 (squash `d9ba4c0`, head `6caa607`, 7/7 checks); independent gate: 2,134 pass / 0 fail / 14,213 assertions / 317 files, with typecheck, build, docs, claims, CLI, changelog, attribution, and the retrieval benchmark green.

---

### `T-509` — Opt-in `PostToolUse` narration

- **Priority**: P3 · **Status**: `DONE (landed via #631)` · **Wave**: Backlog
- **Why**: concise activity feedback without flooding the transcript.
- **Exact scope**:
  - `hooks.postToolUseNarration: true` (default false).
  - One-line `systemMessage` summary with short-TTL lockfile dedup; never block the turn; never print secrets.
- **Out of scope**: changing default `PostToolUse` behavior when the flag is off.
- **Acceptance criteria**: two identical events inside TTL emit one line; flag off emits none.
- **Gate**: `U`.
- **Dependencies / risks**: Fail-open hook invariant (`src/hooks/pack.ts`).
- **Evidence**: Implemented on `feat/v4-receipts-hooks` (`205bc87`). Added `hooks.postToolUseNarration` (default `false`) in settings and updated `runPostToolUseHook` (`src/hooks/pack.ts`) to emit single-line JSON `systemMessage` summaries with short-TTL atomic lockfile deduplication (`.post_tool_narration.lock.json`), fail-open error handling, and Vibeguard secret scrubbing. Covered by `test/t509_post_tool_use_narration.test.ts` (3 pass). Landed via PR #631 (squash `d9ba4c0`, head `6caa607`, 7/7 checks); independent gate: 2,134 pass / 0 fail / 14,213 assertions / 317 files, with typecheck, build, docs, claims, CLI, changelog, attribution, and the retrieval benchmark green.

---

### `T-510` — OTel span bridge and deterministic daily summary

- **Priority**: P2 · **Status**: `DONE (landed via #631)` · **Wave**: Backlog
- **Why**: turn real failures into memory without an LLM or a daemon.
- **Exact scope**:
  - Ingest `traces.ndjson` spans (error/slow/costly) into deduplicated `error` memories keyed by `sig=sha256(signature)`; reinforce confidence on repeat.
  - `memory daily-summary [--date]` deterministic markdown: captures, conflicts, expiry dry-run, open loops.
  - No secrets in span payloads.
- **Out of scope**: starting an OTel collector daemon or requiring an LLM to render daily summaries.
- **Acceptance criteria**: repeated identical spans yield one memory with rising confidence; daily summary is byte-stable for a fixed store; secret scan clean.
- **Gate**: `F`.
- **Dependencies / risks**: Vibeguard `scanSecrets` must run before persistence.
- **Evidence**: Implemented on `feat/v4-receipts-hooks` (`aad8ba4`). Added `src/observability/bridge.ts` (`ingestTraceSpans`) and `memory traces ingest` (`src/cli/observability.ts`, `src/cli.ts`) to classify error/slow/costly spans into deduplicated `failure` memories keyed by `sig=sha256(signature)` with Bayesian confidence reinforcement and Vibeguard `scanSecrets` blocking before persistence; added secret redaction to `startSpan` (`src/observability/trace.ts`) and deterministic tie-breaking in `collectLoops` (`src/governor.ts`) alongside deterministic `memory daily-summary [--date]`. Covered by `test/t510_otel_bridge_daily_summary.test.ts` (4 pass). Landed via PR #631 (squash `d9ba4c0`, head `6caa607`, 7/7 checks); independent gate: 2,134 pass / 0 fail / 14,213 assertions / 317 files, with typecheck, build, docs, claims, CLI, changelog, attribution, and the retrieval benchmark green.

---

### `T-511` — Hybrid Rust native core (phase 1)

- **Priority**: P1 · **Status**: `DONE` (landed via #627; local parity verified 2026-12-06) · **Wave**: Wave 2
- **Why**: cut cold-open, bulk hashing/scanning, and vector top-k time without rewriting the TypeScript product or breaking the fallback.
- **Exact scope (phase 1)**:
  - New workspace `crates/muse-core` (`cdylib` + `staticlib`) with a stable C ABI:
    - `muse_cosine_topk(const float* query, const float* vectors, uint32_t count, uint32_t dims, uint32_t k, uint32_t* out_idx, float* out_score) -> uint32_t`
    - `muse_sha256(const uint8_t* data, size_t len, uint8_t out[32])`
    - Phase 1b: `muse_scan_secrets(const uint8_t* data, size_t len, char* out_json, size_t cap) -> uint32_t`
  - TS facade `src/native/index.ts` using `bun:ffi` `dlopen`; `loadNativeCore()` returns `null` when the library is absent or fails to load. No hard dependency.
  - Build `scripts/build-native.ts`: `cargo build --release` + copy to `dist/native/<platform>-<arch>/`.
  - `package.json`: `native:build`, `native:test`.
  - `.github/workflows/native.yml`: Ubuntu/macOS/Windows matrix builds the crate and runs parity tests.
  - Integrate `cosine_topk` only behind `retrieval.nativeAcceleration: true`; default remains pure TypeScript.
  - Docs: `docs/native-core.md`; decision record for the facade/fallback contract.
- **Out of scope**: full Rust rewrite, replacing Bun/Node, rewriting MCP/CLI/Studio, bundled model weights.
- **Acceptance criteria**:
  - `bun test` passes with the native library absent (fallback path).
  - Parity test compares native vs TS on random vectors (cosine order and scores within 1e-6).
  - Benchmark shows >=2x on 10k x 256 top-k; numbers recorded, not asserted in CI wall-clock.
  - `cargo build --release` passes in CI; no prebuilt binary is committed.
  - If `cargo` is unavailable locally, the builder script exits with an actionable message and the ticket stays `BLOCKED`, not "done".
- **Gate**: `F` + native CI.
- **Dependencies / risks**: Local workstation lacks `cargo`/`rustc`; Wave 2 must not fake native test results.
- **Evidence**: Phase 1 scaffold landed via PR #627 (`crates/muse-core`, `src/native/index.ts`, `scripts/build-native.ts`, `.github/workflows/native.yml`, `retrieval.nativeAcceleration`, `docs/native-core.md`, ADR-018). `bun run native:test` passed (`6 pass / 0 fail`), and the 3-OS native matrix (Ubuntu, macOS, Windows) passed `cargo test` plus FFI parity on the merged head `f71ef57`. Ticket remains `BLOCKED` per its contract because local `cargo`/`rustc` are absent (`bun run native:build` exits `1`: `Missing Rust toolchain: 'cargo --version' failed. Cannot run 'cargo build --release --manifest-path crates/muse-core/Cargo.toml'`); local parity must be re-run once Rust is installed. Local parity completed 2026-12-06 (user-approved rustup install): cargo/rustc `1.100.1`; `bun run native:build` produced `dist/native/linux-x64/libmuse_core.so`; `bun run native:test` passed `6 pass / 0 fail / 58 assertions`; benchmark `10k×256 top-10` measured TS 37.60 ms vs native 4.86 ms (**7.74×**, above the 2× acceptance floor, recorded not CI-asserted).

---

### `T-512` — Lightweight project-selector widget

- **Priority**: P2 · **Status**: `DONE (Phase 1 landed via #627; Phase 2 landed via #632)` · **Wave**: Wave 2 (phase 1 + phase 2)
- **Why**: launch the right project's memory UI without a resident daemon.
- **Exact scope**:
  - Phase 1: `memory projects list|add|remove|open` with a registry at `~/.config/musememory/projects.json`; discover `~/.memory` and the current `.memory`; bounded scan (no whole-home crawl).
  - Phase 2: Tauri 2 app (`apps/widget` or `crates/muse-widget`) with a tray/popover, project list (name, path, count, status), Add Folder, Open Studio (spawn `musememory studio --dir <path> --port 0`, open URL, kill on close), Refresh, Quit.
  - Never write `.memory` directly; only spawn the CLI. No auto-start, no network.
- **Out of scope**: full desktop rewrite, always-on tray daemon, Windows/macOS notarization.
- **Acceptance criteria**: registry/discovery unit tests; manual Linux QA for launch/close; startup <150 ms and binary <10 MB target recorded; app exits with zero orphan processes.
- **Gate**: `U` + manual QA; Phase 2 `F`.
- **Dependencies / risks**: Phase 2 desktop shell depends on Rust/Tauri toolchain; Phase 1 CLI/registry can ship in pure TypeScript.
- **Evidence**: Phase 1 landed via PR #627 in `src/projects/registry.ts` and `src/cli/projects.ts` (`memory projects list|add|remove|open` backed by `~/.config/musememory/projects.json`, bounded discovery of `~/.memory` and current `.memory`, zero direct `.memory` writes). Verified by `test/projects_registry.test.ts` (`2 pass / 0 fail`). Phase 2 landed via PR #632 (head `3ba266a`, squash `27afe19`): `apps/widget` Tauri 2 app (`src-tauri` + static `ui/`), `handleUiCommand` `--port 0` support (`src/cli/ecosystem.ts`, `test/ui.test.ts`), `--self-test` JSON oracle, `apps/widget/scripts/qa-linux.sh`, `apps/widget/README.md`, and `.github/workflows/widget.yml`. Final gate on `3ba266a`: 8/8 CI checks, `2135 pass / 0 fail / 14256 assertions / 317 files`, typecheck/build/docs/claims/CLI/changelog/attribution green, `10 pass / 0 fail` Rust unit tests, release binary `4,919,600` bytes (`4.69 MiB` < `10 MB`), CLI `--version` startup `58 ms` (< `150 ms`), `--self-test` HTTP `200` + `0` orphan processes, and a 5 s Xvfb GUI launch/close smoke. Review fix: browser handoff (`xdg-open`/`open`/`cmd`) failure is now a warning after Studio starts, not a launch failure, with a loopback-URL guard test.

---

### `T-513` — Opt-in LLM adapter

- **Priority**: P1 · **Status**: `DONE (landed via #627)` · **Wave**: Wave 2
- **Why**: add synthesis and ambiguous-conflict help without putting an LLM on the hot write/read path.
- **Exact scope**:
  - Settings under `intelligence.llm`: `url` (https or loopback http), `model`, `apiKeyEnv` (default `MUSE_LLM_API_KEY`), `timeoutMs` (default 30000), `maxTokens` (default 1024), `temperature` (default 0.2).
  - Client `src/intelligence/llm.ts`: OpenAI-compatible `/chat/completions`; Ollama/llama.cpp compatible; no vendor SDK; `AbortController`; response-size cap; typed errors.
  - `memory ask <question> [--context N] [--json] [--model <id>]`: retrieve via `queryContext`, build a fenced context block, call the adapter, print answer + `[m_...]` citations. Unconfigured -> actionable error. No writes.
  - Optional `--llm` for `memory distill` / `memory daily-summary`; deterministic fallback when unset.
  - `memory conflicts --llm` returns advisory suggestions only; never mutates.
  - Security: SSRF-validated URL; key never logged or stored; retrieved content fenced as untrusted; no tool calls from the model; max tokens/timeouts.
- **Out of scope**: putting LLM calls in the hot write/read path, vendor SDK dependencies, or mutating store entries automatically from model responses.
- **Acceptance criteria**:
  - Mock OpenAI-compatible server tests: success, timeout, 4xx/5xx, malformed JSON, oversized response.
  - Unconfigured command exits non-zero with a clear message; no network attempt.
  - API key is redacted from logs/errors.
  - Citations map to the retrieved ids; no-write invariant test.
  - Docs `docs/llm-adapter.md`; decision record.
- **Gate**: `F`.
- **Dependencies / risks**: Reuse `validateEmbedderUrl` / SSRF validation patterns in `src/settings/schema.ts`; regenerate `claims.json` / `docs/cli-reference.md` after CLI changes.
- **Evidence**: Landed via PR #627. Implemented `intelligence.llm` settings (`validateLlmUrl` SSRF defense in `src/settings/schema.ts`), `src/intelligence/llm.ts`, `src/intelligence/workflows.ts`, `memory ask`, `memory daily-summary` (deterministic + `--llm`), `--llm` on `memory distill` and `memory conflicts` (advisory-only), `docs/llm-adapter.md`, and ADR-017. Verified by `test/llm_adapter.test.ts` (`11 pass / 0 fail`, mock OpenAI server: success, timeout, 4xx/5xx, malformed JSON, `tool_calls` rejection, oversized cap, refused redirects, key redaction, unconfigured no-network, fenced context, verified citations, no-write invariant).

---

### `T-514` — Docker reference and runtime image refresh

- **Priority**: P1 · **Status**: `DONE (landed via #626)` · **Wave**: Wave 1
- **Why**: the Docker path was stale, the compose volume mounted `./.musememory` instead of `.memory`, and the image ran the test suite at build time.
- **Exact scope**:
  - `docker-compose.yml`: mount `./.memory:/data/.memory`; set `MEMORY_DIR=/data/.memory` (there is no `MUSE_HOME` env var; `src/root.ts` reads `MEMORY_DIR` / `MUSEMEMORY_DIR` and `MUSEMEMORY_GLOBAL_DIR` / `MEMORY_GLOBAL_DIR`); keep `stdin_open`/`tty`; `command: ["mcp"]`.
  - Pin the store via `MEMORY_DIR=/data/.memory` and document private `0700` host directory permissions.
  - `Dockerfile`: multi-stage builder/runtime; remove `RUN bun test` and `RUN bunx tsc --noEmit`; prod deps only; copy `dist`, `skills`, `docs/agent-reference.md`, `docs/cli-reference.md`, `schema.json`, `claims.json`, `README.md`, `package.json`; non-root `muse` UID 10001; `ENTRYPOINT ["bun", "/app/dist/index.js"]`; `CMD ["mcp"]`.
  - `README.md` Option D and `docs/team-getting-started.md` Docker section updated.
  - Static test `test/dockerfile_contract.test.ts`.
- **Out of scope**: daemonizing Docker containers or adding `MUSE_HOME`.
- **Acceptance criteria**: static test passes; `docker build` succeeds if Docker is available; README commands are copy-paste correct.
- **Gate**: `F` (static) + Docker receipt.
- **Dependencies / risks**: Host `./.memory` `0700` permission alignment with container UID `10001` documented in `docs/team-getting-started.md`.
- **Evidence**: `test/dockerfile_contract.test.ts` (4 pass / 0 fail); `docker build -t musememory:wave1-check .` succeeded (`size=185515022`, ~185.5 MB); `docker run --rm musememory:wave1-check --version` printed `musememory v3.6.0`; full Wave 1 gates green (`2073 pass / 0 fail`).

---

### `T-515` — Archive and project-directory cleanup

- **Priority**: P0 · **Status**: `DONE (landed via #626)` · **Wave**: Wave 1
- **Why**: the working tree carried completed packets, historical plans, and ignored caches.
- **Exact scope**: execute Wave 1 archive moves into `.agents/archive/{artifacts,research,plans}-2026-12-06/` and `.agents/archive/ticket-plan-r17-r18-2026-10-14.md` with archive indexes; add `.agents/goals/README.md`, `.agents/plans/README.md`, `.agents/research/README.md`; clean root caches (`.codegraph/`, `.commandcode/`, `.crush/`, `.docs.hash`, `dist/`, empty `.worktrees/`); update inline references; keep `.memory/**`, `docs/reviews/`, and tracked evidence.
- **Out of scope**: deleting `docs/reviews/`, `.memory/**`, `.stfolder`, `.stignore`, `.stversions`, or `node_modules/`.
- **Acceptance criteria**: `git status` shows only intended changes; `bun run docs:check` passes; `bun test` passes; archive indexes list every moved file with its original path.
- **Gate**: `F`.
- **Dependencies / risks**: `.agents/archive/` is gitignored per ADR-008; tracked source paths are removed cleanly from git while preserved locally in `.agents/archive/`.
- **Evidence**: Archive indexes created under `.agents/archive/{artifacts,research,plans}-2026-12-06/README.md` + `.agents/archive/ticket-plan-r17-r18-2026-10-14.md`; `bun run docs:check` passed (184 links across 170 files); `bun test --timeout 20000` passed (`2073 pass / 0 fail`).

---

### `T-516` — Competition-attribution ledger and active-surface scrub

- **Priority**: P0 · **Status**: `DONE (landed via #626)` · **Wave**: Wave 1
- **Why**: enforce one canonical ledger with no competitor marketing or copied-source attribution in the product.
- **Exact scope**:
  - Designate `docs/research/musememory-comparison.html` as the sole ledger with canonical HTML comment immediately after `<!DOCTYPE html>`.
  - Scrub attribution/competitor comments from `src/` (`sqlite.ts`, `store/propose.ts`, `orchestrator/freshness.ts`, `anchors/verify-write.ts`, `mcp/handlers/audit.ts`, `retrieval.ts`, `retrieval/contracts.ts`, `retrieval/scoring.ts`, `core.ts`, `retrieval/embedders.ts`).
  - Scrub active docs (`README.md`, `docs/concepts.md`, `docs/temporal-contradiction-and-trust.md`, `docs/failure-attribution-and-negative-mining.md`, `docs/graph-provenance-and-lineage.md`, `docs/architecture/global-settings.md`, `apps/website/src/pages/docs.astro`, `.agents/context/*`, `AGENTS.md`).
  - Archive `docs/sow-memai-parity.md` and the four `.agents/context/deep-research-*.md` files intact into `.agents/archive/research-2026-12-06/`.
  - Add `scripts/check-attribution.ts` + `package.json` `attribution:check` preserving functional interoperability paths (`src/migrator/detect.ts`, `src/migrator/adapters/*`, `src/agents/registry.ts`, `src/settings/defaults.ts`, `src/harness/*`) and `CHANGELOG.md` history.
- **Out of scope**: rewriting `CHANGELOG.md` history or breaking functional migrator/registry identifiers.
- **Acceptance criteria**: `bun run attribution:check` passes; `grep -rn` for competitor URLs outside the ledger returns only functional provider paths and `CHANGELOG.md`; full test suite passes; README no longer lists competitor names.
- **Gate**: `F`.
- **Dependencies / risks**: Do not break functional migrator or registry tests.
- **Evidence**: `bun run attribution:check` passed across 394 active files (sole ledger: `docs/research/musememory-comparison.html`); non-exempt `git grep` across tracked tree returned only functional `memory_migrate` catalog param description (`src/mcp/catalog.ts:413`); full Wave 1 gates green (`2073 pass / 0 fail`).

---

## Deferred / Archived SOW Dispositions (`SOW-101`–`SOW-106`)

Recorded from archived `docs/sow-memai-parity.md` (moved to `.agents/archive/research-2026-12-06/sow-memai-parity.md`):

- **`SOW-101` (Proactive Nudges & Check-ins)**: `memory nudge` remains deferred SOW scope; deterministic daily summary overlap is scoped in `T-510`.
- **`SOW-102` (Daily Briefing & Routines Scheduler)**: `memory brief` / `memory routine` primitives shipped; deterministic `memory daily-summary` extended in `T-510`.
- **`SOW-103` (Open-Loop / Task Extraction from Transcripts)**: Harvester + ambient open-loop tracking shipped; open-loop summary section included in `T-510`.
- **`SOW-104` (Calendar / Time-Aware Follow-ups)**: `due_at` / `expires_at` schema and retrieval filtering shipped; `--expired` / `--as-of` hardening tracked in `T-504`.
- **`SOW-105` (Channel Delivery)**: Rejected in planning (#32 closed); terminal-first output only.
- **`SOW-106` (`muse-agents` <-> `musememory` Integration Contract)**: Cross-repo `--for-agent` contract remains deferred outside v4 core waves.

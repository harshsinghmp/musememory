# v4 Orchestration Brief — Archive, Cleanup, Precise Tickets, LLM Adapter, Hybrid Rust Core

> **Author**: Muse (orchestrator/reviewer)
> **Date**: 2026-12-06
> **Repo**: `/home/harsh/projects/github/musememory`
> **Branch baseline**: `dev` @ `752ff07`
> **Status**: Active execution brief. Workers execute Wave 1 (docs/cleanup/tickets) and Wave 2 (LLM adapter + Rust native core scaffold) from this scope.

---

## 0. Non-negotiable constraints

1. **100% local, zero-daemon** (ADR-001). No feature may *require* a background service. Opt-in local processes stay opt-in.
2. **Competition attribution lives in exactly one file**: `docs/research/musememory-comparison.html`. This is the designated ledger, not `.agents/research/`. Every other active surface must be scrubbed of competitor marketing names, URLs, and copied-source attribution. Functional interoperability identifiers are exempt and must keep working (see T-516).
3. **Never touch `.memory/**`** — owned by the engine.
4. **Never delete user work**. Archive instead of deleting when in doubt. `docs/reviews/` is untracked user work: leave it in place.
5. **No `git add -A`** in a shared checkout. Stage explicit paths only.
6. **Landing gate**: a commit is not a delivery. Wave 1 and Wave 2 each get a branch, commit, push, PR; `bun run check:landed` only after merge.
7. **Evidence before claims**: every ticket marked done has a test or a named command receipt. No "should work".
8. **English only** in code, comments, commits, docs.
9. **Do not implement T-511/T-513 in Wave 1.** Wave 1 makes the tickets executable; Wave 2 builds the first vertical slices.
10. **No Rust toolchain is installed** (`cargo`/`rustc` absent). Wave 2 must not fake native results. Scaffold + CI + pure-TS fallback is the honest deliverable; native parity runs in CI or on a machine with Rust.

---

## 1. Audit result — what is complete and what happens to it

### 1.1 `.agents/artifacts/`

| Path | Status | Action |
|---|---|---|
| `README.md` | Active container contract | **KEEP** |
| `WORKTREE-LEASE.md` | Active shared-checkout protocol | **KEEP** |
| `bench-graph-baseline.md` + `.json` | Active measurement evidence, referenced by context index | **KEEP** |
| `outcome-study-2026-11/` | Evidence for published EVD-005/EVD-008 | **KEEP** (tracked evidence) |
| `TECHNICAL_DEBT-wave27.md` | Residual risks referenced by `docs/security/wave27-red-team.md` | **KEEP** |
| `HANDOFF.md` | Stale (v3.1.2, 2026-10-25); superseded by v3.6.0 | **ARCHIVE** |
| `2026-10-26-dashboard-rehaul-rashin-research-and-wave-23-tickets.md` | Historical Wave 23 blueprint, landed | **ARCHIVE** |
| `TECHNICAL_DEBT-wave24-25.md` | Wave 24–25 debt, closed | **ARCHIVE** |
| `TECHNICAL_DEBT-wave26.md` | Wave 26 debt, closed | **ARCHIVE** |
| `audit-2026-11-11/` | Critical audit, findings fixed and re-gated | **ARCHIVE** |
| `audit-and-realigned-roadmap-20261015.md` | Historical roadmap audit | **ARCHIVE** |
| `brief-dayos-inspired-site-redo.md` | Superseded site brief | **ARCHIVE** |
| `gauntlet-wave23-pr1/` | CAPPED, landed PR #337 | **ARCHIVE** |
| `gauntlet-wave23-pr456/` | CAPPED, landed PRs #345–#353 | **ARCHIVE** |
| `gauntlet-wave24-25/` | CAPPED, landed | **ARCHIVE** |
| `gauntlet-wave25-wiring/` | CAPPED, landed | **ARCHIVE** |
| `gauntlet-wave27/` | CAPPED, landed | **ARCHIVE** |
| `handoff-20261015-143202.md` | Historical handoff | **ARCHIVE** |
| `plan-competitor-adaptation-dashboard-graph.md` | Historical plan | **ARCHIVE** |
| `qa-gate-2026-10-22.md` | Historical QA gate | **ARCHIVE** |
| `session-report-2026-10-01-memory-gaps-and-website.md` | Historical session report | **ARCHIVE** |
| `wave-3-sdd-ledger.md` | Landed ledger | **ARCHIVE** |
| `wave-4-sdd-ledger.md` | Landed ledger | **ARCHIVE** |

Archive target: `.agents/archive/artifacts-2026-12-06/` (preserve relative paths). Add a `README.md` index in that folder listing each moved file, its original path, and why it was retired.

### 1.2 `.agents/goals/`

Empty except `.gitkeep`. Nothing to archive. Keep the directory; add a short `README.md` stating that goals are archived when complete and that active goals, if any, live here.

### 1.3 `.agents/research/`

| Path | Status | Action |
|---|---|---|
| `ecosystem-teardown-2026-10.md` | Complete; 69-system scan, historical | **ARCHIVE** |
| `research-brief-agent-memory-migrator.md` | Complete; migrator shipped | **ARCHIVE** |
| `research-brief-walrus-memory-architecture.md` | Complete; brief explicitly says `Status: COMPLETE` | **ARCHIVE** |
| `retirement-audit-2026-10.md` | Complete; findings landed | **ARCHIVE** |
| `.agents/context/deep-research-agentic-memory-evolution.md` | Complete R17–R22 research; milestones shipped | **ARCHIVE** (guard below) |
| `.agents/context/deep-research-memory-mechanisms-2026-09.md` | Complete 86-system matrix; superseded | **ARCHIVE** (guard below) |
| `.agents/context/deep-research-memory-adaptation-2026-10.md` | Complete adaptation shortlist; shipped | **ARCHIVE** (guard below) |
| `.agents/context/deep-research-memory-improvement-2026-10.md` | Complete R23–R26 research; shipped | **ARCHIVE** (guard below) |

Archive target: `.agents/archive/research-2026-12-06/`. Add an index. Update inline references in `.agents/context/roadmap.md`, `.agents/context/index.md`, and `.agents/context/decisions.md` to say "archived 2026-12-06" (do not leave a live path that 404s in the tracked tree).

**Guard for the four `deep-research-*` files**: before moving each one, confirm its durable conclusions are already captured in `roadmap.md`, `decisions.md`, or `current.md`. If a conclusion is missing, add a short "Archived research conclusions (2026-12-06)" note to `roadmap.md` first. Do not rewrite or redact the research documents; they move intact. These four are included because they are tracked, completed, and carry competitor names — the one-ledger rule cannot be enforced while they sit in the active tracked tree.

### 1.4 `docs/research/`

| Path | Status | Action |
|---|---|---|
| `musememory-comparison.html` | Active **published** comparison page (canonical URL `https://harshsinghmp.github.io/musememory/musememory-comparison.html`, title “Muse Memory vs 42 Agent Memory Providers”) | **KEEP — sole competition-attribution ledger** |

This file is confirmed as the ledger, not `docs/sow-memai-parity.md` and not `.agents/research/`: it is the only published comparison surface, and `.agents/context/current.md` records an explicit website competitor-reference cleanup. Add an HTML comment immediately after `<!DOCTYPE html>`:
`<!-- Canonical competition-attribution ledger for musememory. No competitor names or URLs outside this file. -->`

### 1.5 `.agents/plans/` (cleanup scope)

| Path | Status | Action |
|---|---|---|
| `EVOLUTION_PLAN.md` | Historical external-review plan, superseded | **ARCHIVE** |
| `2026-10-20-wave-22-*.md` (2 files) | Wave 22 landed | **ARCHIVE** |
| `local-embeddings-llama-cpp.md` | Embedding track shipped (R21) | **ARCHIVE** |
| `recall-eval-harness.md` | Eval harness shipped (R27) | **ARCHIVE** |

Archive target: `.agents/archive/plans-2026-12-06/`. Keep `.agents/plans/` as an empty working directory with a `README.md` (ignored by git per ADR-008).

### 1.6 Root cleanup

| Path | Action | Blast radius / rollback |
|---|---|---|
| `MISSING_RECEIPTS_REPORT.md` | **ARCHIVE** to `.agents/archive/artifacts-2026-12-06/` | None; historical claim note |
| `.codegraph/` (29 MB) | **DELETE** | Regenerable index; ignored |
| `.commandcode/` (32 KB) | **DELETE** | Local agent cache; ignored |
| `.crush/` (716 KB) | **DELETE** | Local agent cache; ignored |
| `.docs.hash` | **DELETE** | Generated scratch; ignored |
| `dist/` (2.4 MB) | **DELETE** | Regenerable via `bun run build`; ignored |
| `.worktrees/` | **DELETE only if empty** | Worktree lane root; recreated on demand |
| `node_modules/` | **KEEP** | Required for tests; 766 MB is expected |
| `.memory/` | **NEVER TOUCH** | Engine-owned |
| `.stfolder/`, `.stignore`, `.stversions/` | **KEEP** | Syncthing infrastructure |
| `.opencode/`, `.vscode/` | **KEEP** | Local tooling state |
| `docs/reviews/` | **KEEP, DO NOT COMMIT OR DELETE** | Untracked user work |

---

## 2. Ticket register — replace `.agents/context/ticket-plan.md`

Move the historical 751-line register to `.agents/archive/ticket-plan-r17-r18-2026-10-14.md`.
Create a new `.agents/context/ticket-plan.md` titled **"v4 — Local Intelligence, Native Acceleration & Hygiene"** containing the tickets below. Each ticket must include:

- ID, title, priority, status (`OPEN` / `QUEUED` / `BLOCKED`), wave.
- **Why** (user-visible outcome).
- **Exact scope** (files, functions, commands).
- **Out of scope**.
- **Acceptance criteria** (test names and observable behavior).
- **Gate** (`U` unit, `F` full: `bun test --timeout 20000` + `tsc --noEmit` + `bun run build`; `N` docs/spec).
- **Dependencies / risks**.
- **Evidence** placeholder for the worker's receipt.

Ticket IDs are frozen: `T-501`–`T-516`. Do not reuse old IDs.

---

### T-501 — Fix the global CLI SQLite bind crash (P0, Wave 1 code)

**Why**: `memory context`, `memory search`, `memory current get`, and MCP `get_context` can fail with `TypeError: Provided value cannot be bound to SQLite parameter 1` from `recordAccess -> getMemoryById`. The memory tool is unusable in that state. This session reproduced the same signature through the memory MCP server.

**Scope**:
- Reproduce against the built `dist/index.js` and the MCP server path.
- Audit every `getMemoryById`/`recordAccess` call for non-scalar arguments (`undefined`, object, array, number-vs-string).
- Make the boundary reject invalid ids with a typed error or a safe no-op; never let a raw SQLite bind exception escape.
- Check stale `dist/` vs `src/` drift; rebuild `dist/`.
- Files: `src/store.ts`, `src/store/*`, `src/sqlite.ts`, `src/mcp/dispatch/*`, `src/mcp.ts` if still present, `bin/musememory.ts`.

**Acceptance**:
- `test/global_cli_bind.test.ts` (or nearest existing suite) reproduces the failure with a non-string id and asserts the typed/safe behavior.
- The same test passes against a fresh `MEMORY_DIR` temp dir and against a copied real store.
- `bun run build` produces a `dist/index.js` that no longer throws on `memory context` / `memory search`.
- No raw SQLite message in CLI output.

**Gate**: F.

---

### T-502 — Adversarial resilience metrics in the eval harness (P1)

**Why**: correctness claims must include leakage, staleness, and poisoning exposure, not only recall@k.

**Scope**:
- Extend `gradeRecallSet` in `src/quality/eval.ts` with `stale_exposure`, `poison_exposure`, `foreign_exposure`, `retrieved_tokens`, and paired bootstrap confidence intervals.
- Fixture: one clean store + one adversarial store with deterministic markers for stale, poisoned, and cross-project entries.
- `must_not_return` markers; a hit is exposure. Zero on clean, >0 on adversarial.

**Acceptance**: new tests in `test/recall-eval.test.ts`; JSON output includes the axes; clean fixture = 0; each adversarial marker trips exactly its axis.

**Gate**: F.

---

### T-503 — Pre-filter candidate pool expansion (P1)

**Why**: date/confidence/status post-filters currently slice the candidate list too early, producing "timeline amnesia".

**Scope**:
- `src/retrieval/candidates.ts` already over-fetches: `PREFILTER_OVERFETCH_MULTIPLIER = 20`, `PREFILTER_MIN_CANDIDATES = 200`. **Do not add a smaller 4×/40 helper and do not lower these constants** — that would regress the existing union/prefilter path.
- Find the actual early-slice: the temporal/confidence/status/expiry gate path that applies `limit` before filtering, in `hybridSearch` and/or `queryContext`. Replace the early slice with the existing bounded over-fetch helper (or a sibling helper that reuses the same constants) and apply the filters to the wider pool. Keep the final `limit` and token budget authoritative.
- If the existing 20×/200 pool is already used on that path, the ticket is a verification-and-test ticket, not a code change: prove the behavior, add the regression test, and record the finding.
- Do not change default scoring or the `vec`/`fusion` default.

**Acceptance**: a test store with 100 newer irrelevant entries and 5 older matching entries returns the older matches when a date/status filter is active; no duplicate work; p50 regression < 10% on the existing benchmark.

**Gate**: F.

---

### T-504 — Query filter-token sanitization, `--expired`, and historical `--as-of` (P1)

**Why**: leading `#` filter syntax is misread as a search token; expired beliefs vanish from historical reconstruction.

**Scope**:
- Sanitize leading `#` tokens in search queries unless the token is a known language token (`C#`, `F#`) or an intentional tag.
- Add `--expired` recall mode with an `[EXPIRED]` label; never mix expired rows into the default result set.
- Make `--as-of <time>` reconstruct beliefs valid at that time even if they expired later.
- Wire CLI + MCP schema fields compatibly.

**Acceptance**: tests for `C#`/`F#` preservation, `#foo` stripping, expired labeling, and as-of reconstruction across a later expiry.

**Gate**: F.

---

### T-505 — Open Knowledge Format (OKF v0.2) export/import (P2)

**Why**: portable, Git-friendly memory bundles with a round-trip contract.

**Scope**:
- `memory export --okf <dir> [--split auto|file|type]`.
- `memory migrate okf <dir> [--dry-run]`.
- Layout: `<bundle>/memories/<type>/<slug>.md`; stacked `<type>.md` with `<!-- okf-entry -->` escaping when a type exceeds 50 entries; `x_muse` round-trip frontmatter; `daily-summaries/`, `sessions/`, `metrics/overview.md`.
- Bounded import: 50 MB/file, 64 MB/bundle, 10k files, depth 32; `memories/` subtree only; path traversal blocked; dry-run writes nothing.

**Acceptance**: 100-entry round-trip preserves content and metadata; escaping is bijective; traversal and size-limit tests fail closed; dry-run receipt `{would_import, skipped, failed}`.

**Gate**: F.

---

### T-506 — Expiry policy presets and confidence/provenance matchers (P2)

**Why**: policy ergonomics without weakening first-match-wins or pinned exemptions.

**Scope**:
- Extend `src/retention/expiry_policy.ts` with `confidence_below` and `provenance` matchers.
- Add `conservative`, `balanced`, `aggressive` presets.
- Add `memory policy show` and `memory policy apply-preset <name> [--dry-run]`.
- Preserve YAML compatibility and `pin`/first-match-wins semantics.

**Acceptance**: fixture policies match only intended entries; presets are diffable; dry-run makes zero writes; existing expiry tests unchanged.

**Gate**: F.

---

### T-507 — Per-hit verifiable receipts and incremental restore (P2)

**Why**: every served hit should carry a content hash and audit handle; restore should be idempotent.

**Scope**:
- Add `content_hash`, `audit_seq`, and optional `merkle_proof` handles to recall hit serialization, additively (no breaking shape change).
- Add `memory restore --from-mirror` with `{ skipped, restored, failed }`, rebuilding only missing DB/index rows from `.memory/memories/*.yaml`.
- Never overwrite intact rows; fail loud on corrupt YAML.

**Acceptance**: receipts match stored hashes; restore twice yields `skipped == total` on the second run; one corrupt file reports `failed` without aborting the rest.

**Gate**: F.

---

### T-508 — `UserPromptSubmit` auto-recall and TTY-only `autoSave` consent (P2)

**Why**: per-turn recall without letting an agent silently enable saving.

**Scope**:
- Add `UserPromptSubmit` to `src/hooks/pack.ts`; inject top hits inside a fenced `<memory-context>` block; strip/escape injection markup; skip trivial prompts.
- Add `autoSave: true | false | pending` alongside settings; only an interactive TTY may answer the consent prompt.
- `MUSE_AUTO_SAVE=0` cannot be overridden by repo config; MCP tools cannot set `true`.

**Acceptance**: hook output is fenced and escaped; pending state blocks auto-save; non-TTY never flips to true; tests cover all three states.

**Gate**: F.

---

### T-509 — Opt-in `PostToolUse` narration (P3)

**Why**: concise activity feedback without flooding the transcript.

**Scope**:
- `hooks.postToolUseNarration: true` (default false).
- One-line `systemMessage` summary with short-TTL lockfile dedup; never block the turn; never print secrets.

**Acceptance**: two identical events inside TTL emit one line; flag off emits none.

**Gate**: U.

---

### T-510 — OTel span bridge and deterministic daily summary (P2)

**Why**: turn real failures into memory without an LLM or a daemon.

**Scope**:
- Ingest `traces.ndjson` spans (error/slow/costly) into deduplicated `error` memories keyed by `sig=sha256(signature)`; reinforce confidence on repeat.
- `memory daily-summary [--date]` deterministic markdown: captures, conflicts, expiry dry-run, open loops.
- No secrets in span payloads.

**Acceptance**: repeated identical spans yield one memory with rising confidence; daily summary is byte-stable for a fixed store; secret scan clean.

**Gate**: F.

---

### T-511 — Hybrid Rust native core (P1, Wave 2 — BLOCKED on toolchain)

**Why**: cut cold-open, bulk hashing/scanning, and vector top-k time without rewriting the TypeScript product or breaking the fallback.

**Scope (phase 1)**:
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

**Acceptance**:
- `bun test` passes with the native library absent (fallback path).
- Parity test compares native vs TS on random vectors (cosine order and scores within 1e-6).
- Benchmark shows ≥2× on 10k × 256 top-k; numbers recorded, not asserted in CI wall-clock.
- `cargo build --release` passes in CI; no prebuilt binary is committed.
- If `cargo` is unavailable locally, the builder script exits with an actionable message and the ticket stays **BLOCKED**, not "done".

**Out of scope**: full Rust rewrite, replacing Bun/Node, rewriting MCP/CLI/Studio, bundled model weights.

**Gate**: F + native CI.

---

### T-512 — Lightweight project-selector widget (P2, Wave 2 design + phase 1)

**Why**: launch the right project's memory UI without a resident daemon.

**Scope**:
- Phase 1: `memory projects list|add|remove|open` with a registry at `~/.config/musememory/projects.json`; discover `~/.memory` and the current `.memory`; bounded scan (no whole-home crawl).
- Phase 2: Tauri 2 app (`apps/widget` or `crates/muse-widget`) with a tray/popover, project list (name, path, count, status), Add Folder, Open Studio (spawn `musememory studio --dir <path> --port 0`, open URL, kill on close), Refresh, Quit.
- Never write `.memory` directly; only spawn the CLI. No auto-start, no network.

**Acceptance**: registry/discovery unit tests; manual Linux QA for launch/close; startup <150 ms and binary <10 MB target recorded; app exits with zero orphan processes.

**Out of scope**: full desktop rewrite, always-on tray daemon, Windows/macOS notarization.

**Gate**: U + manual QA; Phase 2 `F`.

---

### T-513 — Opt-in LLM adapter (P1, Wave 2)

**Why**: add synthesis and ambiguous-conflict help without putting an LLM on the hot write/read path.

**Scope**:
- Settings under `intelligence.llm`: `url` (https or loopback http), `model`, `apiKeyEnv` (default `MUSE_LLM_API_KEY`), `timeoutMs` (default 30000), `maxTokens` (default 1024), `temperature` (default 0.2).
- Client `src/intelligence/llm.ts`: OpenAI-compatible `/chat/completions`; Ollama/llama.cpp compatible; no vendor SDK; AbortController; response-size cap; typed errors.
- `memory ask <question> [--context N] [--json] [--model <id>]`: retrieve via `queryContext`, build a fenced context block, call the adapter, print answer + `[m_...]` citations. Unconfigured → actionable error. No writes.
- Optional `--llm` for `memory distill` / `memory daily-summary`; deterministic fallback when unset.
- `memory conflicts --llm` returns advisory suggestions only; never mutates.
- Security: SSRF-validated URL; key never logged or stored; retrieved content fenced as untrusted; no tool calls from the model; max tokens/timeouts.

**Acceptance**:
- Mock OpenAI-compatible server tests: success, timeout, 4xx/5xx, malformed JSON, oversized response.
- Unconfigured command exits non-zero with a clear message; no network attempt.
- API key is redacted from logs/errors.
- Citations map to the retrieved ids; no-write invariant test.
- Docs `docs/llm-adapter.md`; decision record.

**Gate**: F.

---

### T-514 — Docker reference and runtime image refresh (P1, Wave 1)

**Why**: the Docker path is stale and the compose volume is wrong (`./.musememory` vs `.memory`), and the image runs the test suite at build time.

**Scope**:
- `docker-compose.yml`: mount `./.memory:/data/.memory`; set `MEMORY_DIR=/data/.memory` (**there is no `MUSE_HOME` env var in this codebase** — `src/root.ts` reads `MEMORY_DIR` / `MUSEMEMORY_DIR` and `MUSEMEMORY_GLOBAL_DIR` / `MEMORY_GLOBAL_DIR`); keep `stdin_open`/`tty`; `command: ["mcp"]`.
- Pin the store: because `MEMORY_DIR` is the resolved store root, the container must not depend on an upward `.memory` scan. Document that the mount is the store, and that the host directory is private (0700).
- `Dockerfile`: multi-stage builder/runtime; remove `RUN bun test` and `RUN bunx tsc --noEmit` from the image; prod deps only; copy `dist`, `skills`, `docs/agent-reference.md`, `docs/cli-reference.md`, `schema.json`, `claims.json`, `README.md`, `package.json`; non-root `muse` UID 10001; `ENTRYPOINT ["bun", "/app/dist/index.js"]`; `CMD ["mcp"]`.
- `README.md` Option D: build/run MCP stdio, compose, volume, healthcheck, no daemon, image size target.
- `docs/team-getting-started.md`: Docker section corrected.
- Static test `test/dockerfile_contract.test.ts`: no test/tsc in runtime stage; non-root; volume path; entrypoint.

**Acceptance**: static test passes; `docker build` succeeds if Docker is available (record if not); README commands are copy-paste correct.

**Gate**: F (static) + optional Docker receipt.

---

### T-515 — Archive and project-directory cleanup (P0, Wave 1)

**Why**: the working tree is carrying completed packets and ignored caches.

**Scope**: execute §1.1–§1.6 exactly; add archive indexes; update every inline reference that would otherwise point at a moved file; keep `.memory`, user work, and tracked evidence.

**Acceptance**: `git status` shows only intended changes; `bun run docs:check` passes; `bun test` passes; archive indexes list every moved file with its original path.

**Gate**: F.

---

### T-516 — Competition-attribution ledger and active-surface scrub (P0, Wave 1)

**Why**: one ledger, no competitor marketing or copied-source attribution in the product.

**Designated file**: `docs/research/musememory-comparison.html` (the single file outside `.agents/research/` that already owns the comparison). Add the canonical HTML comment and keep it as the only ledger.

**Scope**:
- Scrub attribution/competitor comments from source:
  - `src/sqlite.ts:922` "Graphiti-style"
  - `src/store/propose.ts:353` "(mem0 pattern)"
  - `src/orchestrator/freshness.ts:24` "(deja-vu"
  - `src/retrieval.ts:658` "Hindsight"
  - `src/core.ts:5` "Letta/MemGPT-style"
  - `src/retrieval/contracts.ts:62` "Hindsight"
  - `src/retrieval/embedders.ts:7` "borrowed from the qdrant-memory plugin's init pattern"
  - Any other `borrowed from` / `adapted from` / `inspired by` comments found by grep.
  - Replace with neutral mechanism descriptions.
- Scrub active user/agent docs: `README.md` migrator lists, `.agents/context/current.md`, `roadmap.md`, `decisions.md`, `product.md`, `architecture.md`, `index.md`, new `ticket-plan.md`, `AGENTS.md`. Use generic wording ("30+ memory engines; run `memory migrate --list`").
- Neutralize single mentions in `docs/concepts.md`, `docs/temporal-contradiction-and-trust.md`, `docs/architecture/global-settings.md`.
- **Archive, do not rewrite**, `docs/sow-memai-parity.md` (competitive parity SOW; open SOW-101…106 items are recorded in the archive index and the new register's deferred section) and the four completed `.agents/context/deep-research-*.md` files listed in §1.3.
- After the moves, run `grep -rniE "<competitor names/urls>"` over the tracked tree and fix every non-exempt hit. The only allowed hits are `docs/research/musememory-comparison.html`, `CHANGELOG.md` history, and the functional provider/registry paths listed below.
- **Functional exceptions** (must keep working): `src/migrator/detect.ts`, `src/migrator/adapters/*`, `src/agents/registry.ts`, `src/settings/defaults.ts` `allowedProviders`, `src/harness/*` platform detection. These are interoperability identifiers, not marketing. Do not break their tests.
- Historical `CHANGELOG.md` is a record; do not rewrite it. Archived research may keep names in the gitignored archive.
- Add `scripts/check-attribution.ts` + `package.json` `attribution:check`: fail on competitor URLs and attribution phrases outside the ledger; do **not** denylist functional provider ids.

**Acceptance**: `bun run attribution:check` passes; `grep -rn` for competitor URLs outside the ledger returns only functional provider paths and `CHANGELOG.md`; full test suite passes; README no longer lists competitor names.

**Gate**: F.

---

## 3. Execution waves

### Wave 1 — Docs, archive, cleanup, tickets, Docker, attribution (shared checkout)

1. Read `AGENTS.md`, `.agents/standards/execution-kernel.md`, `security-vibeguard.md`, `boundary-governance.md`, `workflows.md`, `git-workflow.md`, `dox-hierarchy.md`.
2. Verify every path/line in this brief before editing; if a line moved, find the behavior, not the number.
3. Create branch `chore/v4-ticket-refresh-cleanup` from `dev`.
4. Execute T-515 (archive/cleanup), T-516 (attribution), T-514 (Docker), and replace the ticket register (T-501–T-516).
5. Update `.agents/context/current.md` (new session block, link to the v4 register), `.agents/context/index.md`, `.agents/context/roadmap.md`, and write a fresh `.agents/artifacts/HANDOFF.md` (or a new handoff file) with the final state.
6. Run: `bun test --timeout 20000`, `bunx tsc --noEmit`, `bun run build`, `bun run docs:check`, `bun run claims:check`, `bun run cli:check`, `bun run changelog:check`, `bun run attribution:check`. Add a concise `CHANGELOG.md` entry under `Unreleased` for the Docker/runtime and cleanup changes.
7. Commit with a structured message; push; open a PR to `dev` with the receipts. Do not merge.
8. Report: files changed, archive index paths, commands/results, PR URL, open risks.

### Wave 2 — LLM adapter + Rust native core scaffold (worktree/PR)

1. Branch `feat/v4-llm-native-adapter` from `dev` in an isolated worktree.
2. Implement T-513 fully (settings, client, `memory ask`, tests, docs, decision record).
3. Implement T-511 phase 1 scaffold (crate, C ABI, FFI facade, fallback, build script, CI, parity test, docs). If `cargo` is absent, do not fake it: leave the ticket `BLOCKED`, record the exact command, and make the TS fallback test pass.
4. Add T-512 phase 1 (`memory projects` registry/discovery) only if time remains; otherwise keep it as a precise ticket.
5. Run `bun run claims:generate` first (regenerates `docs/cli-reference.md`, `mcp-tool-matrix.json`, `claims.json` — never hand-edit them), then the full gate. Add the `CHANGELOG.md` `Unreleased` entry. Commit; push; open a PR to `dev`. Do not merge.
6. Report: PR URL, executed vs blocked, receipts.

### Wave 3 — Review and integration (orchestrator)

- Fresh review of both PRs against this brief.
- Run the gates on the merged tree.
- Fix small findings directly; delegate substantial rework as a new `delegate_task`.
- Merge only after `check:landed` can prove remote reachability.

---

## 4. Definition of done

- `.agents/artifacts`, `.agents/research`, `.agents/plans` contain only active material; every retired file is in `.agents/archive/` with an index.
- `.agents/context/ticket-plan.md` is the precise v4 register, not the historical 751-line plan.
- T-514 Docker changes are real and tested statically.
- Competition names/URLs/attribution appear only in `docs/research/musememory-comparison.html`, with documented functional exceptions.
- `CHANGELOG.md` has an `Unreleased` entry for every shipped user-visible change.
- `bun run claims:generate` has been run after any CLI/tool change, and `claims:check` + `cli:check` pass.
- `git status` is clean except `docs/reviews/` (user work) and the branch changes.
- Wave 2 has a working LLM adapter and an honest Rust/fallback scaffold, or an explicit BLOCKED receipt with the exact missing toolchain.
- No claim of "landed" before `bun run check:landed` exits 0.

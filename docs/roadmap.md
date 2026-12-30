# Roadmap

> The delivery board for musememory. Work moves through four deterministic
> phases and ships as a pull request from `dev` to `main`, with a GitHub
> milestone per sprint.
>
> Live tracking: [GitHub Issues & Milestones](https://github.com/harshsinghmp/musememory/issues).
> Released history: [CHANGELOG](../CHANGELOG.md).

## Phases

```
[ 📋 Requested ] ──► [ 📅 Planned ] ──► [ ⚡ In Progress ] ──► [ ✅ Done ]
 (Issues / PRs)     (Sprint Backlog)    (Active PR / Milestone)  (Shipped to Main)
```

## Versioning protocol (`vX.Y.Z`)

| Part | Meaning |
| --- | --- |
| `X` (Major) | Breaking architectural changes, core schema shifts, protocol overhauls. |
| `Y` (Feature) | Substantive new agent capabilities, MCP tools, CLI subcommands. |
| `Z` (Minor / Hotfix) | Bug remediations, security patches, performance work, urgent hotfixes. |

---

## 📋 Phase 1 — Requested (backlog)

Incoming proposals and tracked work. The backlog is **zero** as of 2026-12-02; the 4.0 shelf
records the deliberate deferrals rather than leaving them as untriaged issues.

- [x] **#610** — dispatch split complete: `dispatch.ts` 1,894 → 77 lines, 132 cases across six domain modules.
- [x] **#506** — `store.ts` 2,916 → 1,981 and `retrieval.ts` 2,568 → 1,103 behind stable facades.
- [x] **#498** — shared serving gates + one candidate module; ranking defaults held by ADR-014 on evidence.
- [x] **#612** — memory-row write contract; other tables keep their own SQL by decision.
- [ ] **4.0 shelf** — #496 (verb core), #497 (local embedder), #499 (HLC/Merkle sync), #494 (SDK-blocked `server/discover`), plus multi-scale temporal rollups. Not scheduled; each reopens only with the precondition in ADR-016.

## 📅 Phase 2 — Planned

- *(none — no confirmed feature is waiting on this line.)*

## Shipped `v4.0.0` Milestone (2026-12-30)

Upgraded **`v3.7.1`** → **`v4.0.0`** (tag `v4.0.0`, [release](https://github.com/harshsinghmp/musememory/releases/tag/v4.0.0)):
- **Lean 12-tool MCP surface (#667):** 130 flat tools → 12 read/write-separated tools (`7 RO`, `4 W`, `1 DEST`); 7 profiles → 3 (`readonly`, `core`, `full`).
- **Pure Blood native binary + OpenSSL 3 `libcrypto` (#668, #670, #671, #672):** zero JS runtime, zero-loss `memory upgrade` from `v3.7.1`, offline trigram embeddings, local-only PageIndex, Pure Blood SSG site + `playground.wasm`, Tauri 2 tray widget updates, and 20 signed cross-platform release assets. Single source of truth: **[`blood/README.md`](../blood/README.md)**.

## ⚡ Phase 3 — Next / Post-Cutover

- Post-cutover legacy TS/Bun/Astro retirement (Destructive Command Gate — awaiting dogfood soak + explicit approval).
- Optional CI `axe-core` JS ruleset check and evaluating Blood post-1.0 native Windows runner (see [`blood/README.md`](../blood/README.md#6-blood-release-watch-checklist--pre-v40-backlog)).

> **Closed as decided (2026-12-02):** #612 (the memory-row write contract is the boundary), #500
> (no consumer for OKF/MIF), #502 (candidate stage of #498), #503 (needs a local model), #496/#497/#499
> (4.0 shelf), #494 (SDK-blocked), and #39/#40/#41/#43/#44 (speculative, duplicate, or
> daemon-dependent).


## 🔐 Cryptographic agility and the post-quantum migration

**Dated 2026-11-27.** NIST **IR 8547 final (2026-10-27)** removed the draft's
exemption for 128-bit classical parameters, so Ed25519 is **deprecated after
2030-12-31**, **disallowed after 2035-12-31**, and from **2031-01-01** any
deployment that still relies on it — verify-only included — owes a documented
risk acceptance; attestation verification is therefore now registry-dispatched
with an optional `sig_scheme` on the envelope, which lets an ML-DSA-65 verifier
(phase 1, 2027 H1) and hybrid `ed25519+ml-dsa-65` signing (phase 2) land without
a wire break, with the per-use inventory, owner, review date and the full phase
plan in the [crypto inventory](crypto-inventory.md).

## 🔧 Engineering debt (audited, deliberately deferred)

Found by the 2026-10-21 cross-file invariant audit. Each item is a real
duplication with a behaviour consequence; each was deferred because collapsing
it changes runtime behaviour and therefore needs its own test pass.

### 1. Three divergent per-type TTL tables

| Table | Location | `adr` | `constraint` | `negative` |
| :--- | :--- | :--- | :--- | :--- |
| `DECAY_POLICIES.stale_after_days` | `src/retention.ts` | 90 | 90 | 90 |
| `DEFAULT_EXPIRY_DAYS_BY_TYPE` | `src/retention.ts` | 365 | never | 180 |
| `DEFAULT_BUILTIN_EXPIRY_POLICY` | `src/retention/expiry_policy.ts` | 365 | pinned (never) | 180 |

`src/retention.ts` claims *"Both live here so they cannot drift apart again"* —
and they already have. The consequence: a `constraint` is written with
`expires_at = never` yet `memory nudge` and `memory stale` still report it as
"stale by policy (90d limit)". **Fix:** one table, one owner, and derive the
stale policy from the expiry policy rather than restating it.

### 2. Nine separate token estimators

`src/compress.ts`, `src/compaction/tokens.ts`, `src/orchestrator/context.ts`
(two — one text, one per-entry), `src/benchmark/suite.ts`, `src/retrieval.ts`,
`src/retrieval/tree-index.ts`, `src/retrieval/tiered.ts`,
`src/store/sidecars.ts`, `src/pageindex/engine.ts` — and
`src/retrieval/ranking.ts` / `src/retrieval/engine.ts` use *different field
sets* (content-only vs title+content). Two "identical" budgets can therefore
mean different token counts depending on the path. Six further inline
estimator expressions (no named function) sit in `src/store/sidecars.ts`,
`src/pageindex/engine.ts`, `src/retrieval.ts`, `src/retrieval/engine.ts` and
`src/retrieval/ranking.ts`.

**Fix:** one `estimateTokens(text)` in `src/compaction/tokens.ts`, imported
everywhere — **but the collapse is not behaviour-neutral.**
`src/orchestrator/context.ts` deliberately consumes the *pessimistic* measure
(`dualMeasureTokens(...).conservativeTokens`), so folding it onto the standard
`chars/4` measure would change tier-0/1 budgets and the golden recall
fixtures. The pessimistic measure has to be part of the shared contract, not
discarded by it.

### 3. Divergent limit-clamping ceilings

`src/retrieval.ts` clamps to 500; `src/retrieval/engine.ts` and
`src/retrieval/ranking.ts` clamp to 200; `src/mcp.ts` uses 5–50, 10–100 and
50–500 in **seven** separate places (four distinct ranges across the repo).
`muse_context` cannot return more than 200
results while `get_context` can return 500, from the same store and the same
query. **Fix:** one exported limit policy, referenced by every retrieval path.

### 4. Twelve exports with zero callers

`src/sqlite.ts::deleteMemoryById`, `src/graph.ts::detectGraphProvider`,
`src/types.ts::MAX_TITLE_LENGTH` *(now used)*, `src/types.ts::MAX_TAGS`
*(now used)*, `src/circuit.ts::resetAllCircuitBreakers`,
`src/retrieval.ts::computeApplicability`, `src/consolidate.ts::topicSlug`,
`src/agents/detect.ts::clearBinaryCache`,
`src/retrieval/tree-index.ts::loadPartition` / `loadShard` / `deleteTreeIndex`,
`src/retrieval/embedders.ts::SEMANTIC_COSINE_MAX_THRESHOLD`,
`src/settings/watcher.ts::watchSettings`, `src/settings/migration.ts::migrateSettingsStore`.
`MAX_TITLE_LENGTH` and `MAX_TAGS` were resolved in this pass (the store and
harvester now use the constants, and `MAX_DRAFT_TITLE_LENGTH` was added for
the 140-character draft title). The remainder are candidates for deletion, but
some may be intended public API for library consumers — **fix:** confirm
intent per symbol before removing.

> **Count correction (2026-10-22).** The heading above was "Fourteen"; the
> list is 12 dead exports plus 2 already resolved, so the dead set is
> **twelve**. The wider figure — exports with no caller *outside their own
> file* — is **74** (12 dead plus 62 that are internal-only but still
> `export`ed, e.g. `src/plasticity.ts::loadHebbianGraph`,
> `src/sqlite.ts::rowToMemoryEntry`, `src/store.ts::recordAccess`). Use the
> narrower 12 when the intent is deletion; use 74 when the intent is to stop
> advertising internals as public API.

## ✅ Phase 4 — Done (shipped to production)

| Milestone / feature | Shipped release / tracker |
| :--- | :--- |
| **Architecture target** — dispatch/store/retrieval facades and one memory-row write contract | post-3.6.0 · #610, #506, #613, #623, #624 |
| **Retrieval seams** — shared serving gates, opt-in union/additive, one candidate module | v3.6.0 · #602, #603, #606 |
| **Tiered retrieval engine** — deterministic Tier 0 (manifest), Tier 1 (invariants), Tier 2 (bounded bodies) knapsack retrieval | shipped v1.11.0 |
| **Provenance and claim ledgers** — direct memory citations with `[RAW]`, `[FETCH]`, `[SEARCH]` and `[INFER]` confidence tagging | shipped v1.11.0 |
| **Frozen context snapshots** — immutable SHA-256 state tracking for reproducible agent execution | shipped v1.11.0 |
| **Native prompt registry** — declarative prompt library and runner (`.memory/prompts/*.md`, `memory prompt run`) | shipped v1.11.0 |
| **Gauntlet iteration ledger** — multi-turn improvement loop with plateau detection | shipped v1.11.0 |
| **Strict health gate** — comprehensive `memory verify --strict` referential, link and secret validator | shipped v1.11.0 |
| **SOW-201**: Live runtime file & symbol verification gate (`STRONG`/`WEAK`/`STALE`) | shipped v1.8.0 |
| **SOW-202**: Deterministic relevance cutoff gate (hard score threshold ≥ 0.45) | shipped v1.8.0 |
| **SOW-203**: Git code-drift scanner CLI (`memory drift` / `memory check`) | shipped v1.8.0 |
| **SOW-204**: Gradient-free Hebbian co-activation plasticity | shipped v1.8.0 |
| **SOW-205**: Semantic memory prompt compression (`memory compress`) | shipped v1.8.0 |
| Turnkey agent skills suite (`muse-ground`, `muse-capture`, …) | shipped v1.7.0 |
| AST symbol graph integration (CodeGraph / Graphify) | [#35](https://github.com/harshsinghmp/musememory/issues/35) / v1.7.0 |
| Zero-friction installation lifecycle fix | shipped v1.7.1 |
| Proactive nudges & check-ins (`memory nudge`) — SOW-102 | [#28](https://github.com/harshsinghmp/musememory/issues/28) |
| Daily briefing & routines scheduler (cron-invoked, no daemon) — SOW-102 | [#29](https://github.com/harshsinghmp/musememory/issues/29) |
| Open-loop / task extraction from transcripts — SOW-103 | [#30](https://github.com/harshsinghmp/musememory/issues/30) |
| Calendar / time-aware follow-ups (`due_at` / `expires_at`) — SOW-104 | [#31](https://github.com/harshsinghmp/musememory/issues/31) |
| muse-agents ↔ musememory integration contract (`--for-agent`) — SOW-106 | [#33](https://github.com/harshsinghmp/musememory/issues/33) |
| Dynamic prompt token budgeter (`--token-budget N`) | shipped v1.1.0 |
| Scene-based hierarchical consolidation (`memory consolidate`) | [#1](https://github.com/harshsinghmp/musememory/issues/1) |
| Autonomous verification oracle (`memory verify <id>`) | [#2](https://github.com/harshsinghmp/musememory/issues/2) |
| Multi-hop causality graph tracer (`memory trace <id>`) | [#3](https://github.com/harshsinghmp/musememory/issues/3) |
| In-place core memory partitioning (`memory core`) | [#4](https://github.com/harshsinghmp/musememory/issues/4) |
| Automated post-turn transcript harvester hook | [#5](https://github.com/harshsinghmp/musememory/issues/5) |
| Real-time agency SSE hub (`memory daemon`) | [#6](https://github.com/harshsinghmp/musememory/issues/6) |
| Local offline hybrid vector engine | [#7](https://github.com/harshsinghmp/musememory/issues/7) |
| Delete deprecated `MemoryStore` shim | [#8](https://github.com/harshsinghmp/musememory/issues/8) / v1.5.0 |
| Self-evolving skill distillation | [#9](https://github.com/harshsinghmp/musememory/issues/9) |
| 3-layer progressive disclosure | [#10](https://github.com/harshsinghmp/musememory/issues/10) |
| Bi-temporal reinforcement feedback | [#11](https://github.com/harshsinghmp/musememory/issues/11) |
| Ambient open-loop tracker | [#12](https://github.com/harshsinghmp/musememory/issues/12) |
| Knowledge graph UI v2 | [#13](https://github.com/harshsinghmp/musememory/issues/13) |

---

See also: the wave-by-wave delivery history in
[`.agents/context/current.md`](../.agents/context/current.md) and the full
release history in the [CHANGELOG](../CHANGELOG.md).

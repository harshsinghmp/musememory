# 🏛️ Locked Architectural Decisions (ADRs)

> **Directive**: These decisions are binding. Do not casually reopen or refactor away from these foundations.

---

### ADR-001: Zero-Daemon, File-Backed Engine
- **Decision**: All storage and indexing run in-process using embedded SQLite (`bun:sqlite` / SQLite3) and flat Markdown/JSON files.
- **Rationale**: Developers and AI agents must not be blocked by disconnected Docker containers or background server crashes.

### ADR-002: Dual-Persistence (SQLite + YAML Mirror)
- **Decision**: Memory entries are stored in indexed SQLite for sub-millisecond retrieval and simultaneously mirrored to `.memory/memories/*.yaml`.
- **Rationale**: Enables lightning-fast programmatic queries while preserving 100% human and Git diff readability.

### ADR-003: MCP Stdio Protocol
- **Decision**: Implement Model Context Protocol via standard I/O (`stdio`).
- **Rationale**: Cleanest, lowest-overhead integration across all AI agent harnesses (Claude Code, Cursor, Antigravity, OpenCode).

### ADR-004: In-Flight Secret Interception (Vibeguard)
- **Decision**: Secrets are scanned in-memory before file writes and rejected immediately.
- **Rationale**: Once a secret enters a local database or git repository, rotating and purging it causes severe disruption.

### ADR-005: Bun-First Runtime & Toolchain
- **Decision**: Use Bun as the primary test runner, bundler, and local runtime, compiling to portable Node.js binaries for npm distribution.
- **Rationale**: Instant test iteration (`bun test`) and seamless zero-dependency distribution.

### ADR-006: Harness-Independent Hook Installation (Global Standard First)
- **Decision**: `memory hooks install` resolves its target as explicit `settingsPath` → explicit `--harness` opt-in → global standard (project `.agents/hooks.json` when a `.agents/` directory exists, otherwise `~/.agents/hooks.json`). A harness path (e.g. `~/.claude/settings.json`) is never auto-selected, and `connectAgent` skips harness-specific agents without an explicit `--harness` opt-in.
- **Rationale** (principal ruling, 2026-10-15): the runtime is vendor-neutral — hooks must not couple memory to one harness or create a harness directory unprompted. A pre-existing harness settings file does not imply consent; only `--harness claude` does.

### ADR-007: Client Scope Descoped from the Memory Store
- **Decision** (2026-11-09): `scope: client` is not added to `MemoryScope`. Client enclaves remain an explicit encrypted vault (`memory enclave create|list|put|rotate`) outside normal retrieval, recall, and MCP surfaces.
- **Rationale**: wiring a tenant scope through store/retrieval/sync would make cross-tenant disclosure a single filter bug away. The encrypted vault has its own key lifecycle and is auditable at the CLI boundary. Revisit only with a tenant-aware store substrate and per-client key rotation tests.

### ADR-008: Agent Workspace Tracking Boundary (T-450)
- **Decision** (2026-11-09): keep `.agents/standards/`, `.agents/skills/`, `.agents/context/`, `.agents/brand/`, `.agents/artifacts/` and `.agents/research/` tracked. Ignore new ephemeral state under `.agents/plans/`, `.agents/archive/`, `.agents/worktree-leases/` and `.agents/scratch/`. Already-tracked files stay tracked for history; the rule applies to new files.
- **Rationale**: standards, skills, decisions, evidence and audit artifacts are collaborator-facing truth. Plans, leases and scratch are per-agent working state that causes churn and merge noise. Removing already-tracked history would break links in prior tickets, so the boundary moves forward only.

### ADR-009: Browser Origins Are Denied by Default (v3.4.6)
- **Decision** (2026-11-27): the loopback MCP HTTP server refuses any request carrying an `Origin` header unless that exact origin is listed in `--allowed-origins`, on both the preflight and the actual request. Native clients — which send no `Origin` — remain tokenless-capable on loopback.
- **Rationale**: a tokenless loopback server is reachable by any page the user visits; the browser is the only caller that reliably identifies itself, so the header is the boundary. Default-deny keeps the local developer workflow intact while closing the drive-by case. Revisit only with a per-session nonce issued through a native handshake.

### ADR-010: Instruction-Bearing Writes Wait as Candidates (v3.4.6)
- **Decision** (2026-11-27): a write whose title+content trips the instruction classifier is persisted as `candidate` unless the caller passes `confirmed: true`, and it never reaches CURRENT.md from that path. `provenance` records channel, agent and capture time; no prompt hash is invented.
- **Rationale**: OWASP LLM01:2026 treats memory persistence as an injection path, and ASI06 names the same failure. A false positive costs one confirmation; a false negative replays an attacker's rule as knowledge in every later session. The classifier is deliberately conservative (strong idioms, or two of four weak signals, prose only).

### ADR-011: Release Assets Are Signed and Verified In-Job (v3.4.6)
- **Decision** (2026-11-27): publishing a release triggers `release-assets.yml`, which signs the SBOM and `SHA256SUMS` keyless with cosign and runs `verify-blob` against this workflow's identity at the tag before uploading. A signature nobody checks is not shipped.
- **Rationale**: build provenance says who built an artefact, not what is inside it, and the 2026 incident class defeated provenance. The SBOM is the only place the `--external` native binary appears with a hash. Keyless avoids a long-lived signing key in the repository; the identity check makes another workflow's signature fail.

### ADR-012: 3.x Is a Compatibility Line; Surface and Retrieval Changes Wait for 4.0
- **Decision** (2026-11-27): tool names, ranking inputs and the on-disk format are frozen for 3.x. Concretely:
  - **#496 — no 126 → ~20 verb consolidation in 3.x.** Profiles (`core`, `coding`, `debugging`, `review`, `architecture`, `maintenance`, `full`) remain the token-control surface; `full` is opt-in. A 4.0 release may introduce the verb core plus a `memory_query` long tail, with an alias table and at least one 3.x release of deprecation warnings.
  - **#502 — `prefilter` stays opt-in.** Flipping the default changes which memories can enter the candidate set, and the zero-match penalty is not equivalent to a full scan. It becomes the default only after a benchmark on ≥2,000 entries shows a p95 improvement with recall@5 unchanged; the SQL candidate union is the 4.0 path.
  - **#497 — no in-process embedder in 3.x.** `vec0` KNN already replaced `index.json`, but shipping ONNX/llama.cpp means a new native dependency and model distribution. The HTTP embedder remains the semantic path; the local embedder is a 4.0 workstream.
  - **#494 — `server/discover` stays blocked.** Resources and prompts shipped in 3.4.5; the 2026-07-28 revision is absent from the installed SDK's `SUPPORTED_PROTOCOL_VERSIONS`, and the server will not claim a revision it cannot negotiate.
- **Rationale**: every one of these is a client-visible contract change. A 3.x patch that renames a tool or narrows a candidate set breaks prompts and scripts that users already wrote, for an efficiency gain they did not ask for. The compatibility line is what makes the security fixes shippable in patch releases. The 4.0 release must ship a migration table, not just new names.

### ADR-013: CURRENT.md Is Flow, USER.md Is Identity — Different Concurrency Contracts
- **Decision** (#501): the two files are different kinds of document, so they get different write semantics even though both reach the model on the first turn.
  - **`CURRENT.md` is the project's flow/status document.** Its constraint block is append-like: `writeCurrentFile` acquires the single store lock (`withStoreLock`, `src/lock.ts` — the only lock primitive), re-reads the file *inside* the lock and unions the on-disk constraint lines with the incoming ones (trimmed equality, on-disk order first, new lines appended). Two agents that both read before either writes both survive; that is the lost-update case. The handoff, workstream and status sections stay **last-writer by design** — they describe where the project is now, and merging two agents' status reports describes a state neither is in. Pruning is the exception to the union: `syncConstraints` passes `{ mergeConstraints: false }`, because the lines it is removing are still on disk when the write starts, and a union would resurrect every retired constraint.
  - **`USER.md` is the user's identity** — style, preferences and project-specific choices — and a **whole-document** contract. A merge of two people's preferences would invent a profile nobody wrote, so `setUserProfile` runs under the same lock and takes an optional `expectedHash` from `getUserProfileHash` (sha256 of the **raw bytes**: change detection, not the content-normalising digest). A mismatch throws `UserProfileConflictError` and leaves the file byte-identical; the caller must re-read and reapply. `force: true` is the deliberate overwrite, and omitting `expectedHash` keeps the historical blind set — documented as an explicit set, and what the MCP tool and the UI call sites still do. The CLI exposes the pair as `memory user set --expect <hash> | --force`.
- **Rationale**: concurrency semantics should follow what a document *means*, not one generic rule applied to every Markdown file. Union is correct exactly where the document is a set of independent assertions (constraints) and wrong where it is a single authored profile. Both rules share one lock, so there is a single place where cross-process serialisation can go wrong. A CRDT or a three-way merge for `USER.md` — reconciling two concurrent edits instead of refusing one — is a **4.0 path**: it needs a stored merge base and a conflict model for prose, and it cannot land inside the 3.x compatibility line (ADR-012).

### ADR-014: Retrieval Defaults Stay `vec` + `fusion` Until Labeled Evidence (v3.6.0)
- **Decision**: `hybridSearch` keeps `candidateSource: "vec"` and `scoring: "fusion"` as its defaults. `--candidates union` and `--scoring additive` remain composable opt-ins; the shared serving gates (ADR-012 / #602) apply to every path.
- **Evidence** (2026-12-02): 10,000 entries — default hybrid p50 **20.19 ms**, union **62.39 ms**, union+additive **43.89 ms**, full-store additive **488.31 ms**; cold open 1,505 ms. A labeled synthetic set graded on a fresh store: hybrid **1.000**, additive **0.980**, `queryContext` **0.980**.
- **Rationale**: the union changes which memories can become candidates; the additive strategy re-orders every `--hybrid` caller and its full-store form is 4.7× the path it mirrors. Latency alone is a cost, and a synthetic-title set is a regression signal, not a ranking benchmark. A default change is a contract change for every caller and does not belong in a 3.x patch.
- **Unblock**: a labeled large-store query log (or a promoted golden set) showing the alternative ranks at least as well, followed by its own measured change. The benchmark and quality harness are the oracle.

### ADR-015: Dispatch Splits by Domain Behind a Router, Incrementally
- **Decision**: `mcp/dispatch.ts` is reduced by moving cohesive tool domains into `mcp/handlers/<domain>.ts`. Each module exports its handler and the exact set of names it owns; `dispatchToolCall` routes by prefix (`muse_`) or explicit set before the remaining switch. The first domains are muse (#611) and audit/ADR/anchor/drift (#615); #610 tracks the rest.
- **Constraints**: moved case bodies stay verbatim; a structural test must prove the module's name set equals the catalog's names for that domain; unknown names keep the same `unknown tool <name>` error. No behaviour change, no catalog change.
- **Rationale**: incremental extraction keeps every PR reviewable and test-covered, unlike a 1,894-line move with no stable checkpoint. The end state is a thin router plus domain modules, not a new abstraction layer.

### ADR-016: Module Splits Stop at the Facade — and the Backlog Ends at the 4.0 Shelf (2026-12-02)
- **Decision**: the architecture target is complete at the facade boundary. `dispatch.ts` is a 77-line router over six domain handler modules; `store.ts` is a 1,981-line facade over `store/{lifecycle,mirror,propose,query-cache,kernel}`; `retrieval.ts` is a 1,103-line facade over `retrieval/{scoring,wikilinks,format,candidates,contracts,kernel}`. Public export names, identities, signatures and behaviour are unchanged and pinned by tests.
- **Why stop here**: `queryContextImpl` (the engine) stays in the retrieval facade because the format module calls it through the kernel; moving it would widen the seam without shrinking ownership. The remaining bodies are the engine and the read/write paths, not accidental piles. Further line-count splitting is not a goal — a module is a cohesion boundary, not a size target.
- **4.0 shelf (recorded, not scheduled)**: #496 (verb core), #497 (local embedder), #499 (HLC/Merkle sync) and #494 (`server/discover` / 2026-07-28) are deliberately not 3.x work. The first three break a contract or add a native dependency; the fourth is blocked on the SDK (`@modelcontextprotocol/sdk@1.32.2` tops out at `2025-11-25`, verified 2026-12-02). Reopen each only with its stated precondition: a migration table, a packaged model, a wire-format spec, or an SDK that ships the revision.
- **Backlog policy**: no issue stays open without active work. A closed issue carries either a shipped receipt or the decision and its reopen condition; the roadmap keeps the 4.0 shelf visible so closure is not amnesia.
- **Rationale**: the earlier failure mode was a backlog that mixed shipped work, speculative features and blocked items, so every session re-litigated the same list. Decisions with explicit reopen conditions end that loop without pretending the future work does not exist.

---

### Governance Note — Single Competition-Attribution Ledger & v4 Archive Pass (2026-12-06)
- **Sole ledger**: [`docs/research/musememory-comparison.html`](../../docs/research/musememory-comparison.html) is the single designated competition-attribution ledger (`T-516`). Active source comments, docs, and context files must describe mechanisms neutrally without competitor marketing names or URLs, while preserving functional interoperability identifiers (`src/migrator/detect.ts`, `src/migrator/adapters/*`, `src/agents/registry.ts`, `src/settings/defaults.ts` `allowedProviders`, `src/harness/*`) and `CHANGELOG.md` history. Enforced by `bun run attribution:check`.
- **Archive & register refresh**: Completed October–November 2026 research, plans, gauntlets, and the historical 751-line R17b/R18 register were retired to `.agents/archive/` (archived 2026-12-06 per ADR-008). Active work is tracked in [`ticket-plan.md`](./ticket-plan.md) (`T-501`–`T-516`).

---

### ADR-017: Opt-In LLM Adapter Boundary (Zero Hot-Path Coupling, SSRF & Fencing, T-513)
- **Decision** (2026-12-06): LLM synthesis (`src/intelligence/llm.ts` and `src/intelligence/workflows.ts`) is strictly opt-in under `intelligence.llm` (`url`, `model`, `apiKeyEnv`, `timeoutMs`, `maxTokens`, `temperature`) using direct `fetch` against OpenAI-compatible `/chat/completions` endpoints with no vendor SDKs. Hot-path writes (`propose`/`capture`) and reads (`queryContext`, `hybridSearch`, MCP retrieval) never invoke an LLM.
- **Constraints**: `validateLlmUrl` allows only `https:` or strict loopback `http:` (`localhost`, `127.0.0.1`, `::1`), rejecting metadata/link-local hosts and embedded credentials. API keys come from `process.env[apiKeyEnv]` (`MUSE_LLM_API_KEY` default), are never persisted in `settings.json`, and are redacted from errors and responses. Retrieved memory content is fenced inside `<muse-memory data-not-instructions="true">` via `src/security/context_sanitizer.ts`, `tools`/`functions` are omitted and model `tool_calls` rejected, response size is capped (1 MiB default), `memory ask` performs zero writes (`recordAccess: false`), `memory conflicts --llm` is strictly advisory, and `distill`/`daily-summary` keep deterministic defaults when `--llm` is omitted.
- **Rationale**: Preserves ADR-001 (zero-daemon, deterministic offline behavior) and OWASP LLM01 boundaries while enabling synthesis and advisory triage when explicitly requested.

### ADR-018: Hybrid Rust Native Core Facade & Pure-TypeScript Fallback Contract (T-511)
- **Decision** (2026-12-06): Performance-critical primitives (`muse_cosine_topk`, `muse_sha256`, `muse_scan_secrets`) live in an optional pure-`std` Rust workspace crate (`crates/muse-core`, `cdylib` + `staticlib`) loaded lazily via `bun:ffi` `dlopen` behind `src/native/index.ts`. Integration into `hybridSearch` is gated behind `retrieval.nativeAcceleration: true` (default `false`).
- **Constraints**: `loadNativeCore()` must return `null` without throwing when the compiled shared library is absent, when running on Node.js (`dist/index.js`), or when `dlopen` fails; `cosineTopK`, `sha256NativeOrTs`, and `scanSecretsNativeOrTs` must always fall back seamlessly to pure TypeScript. No prebuilt native binaries are committed to the repository; builds run locally via `bun run native:build` or in CI via `.github/workflows/native.yml` across Ubuntu/macOS/Windows.
- **Rationale**: Keeps TypeScript and Bun/Node portability intact (ADR-005) while providing an opt-in native acceleration seam with verifiable numeric parity (`<= 1e-6` on cosine similarity) and zero hard toolchain dependency.

# Blood Upgrade Watch Checklist & Project Backlog

> **Purpose:** Two living trackers for the Pure Blood port (`feat/blood-port`, PR #668):
> 1. **Every-Blood-Release Checklist** — run whenever `anomalyco/blood` ships a new pre-`1.0` release until Blood stabilizes.
> 2. **Later & High-Value Backlog** — prioritized improvements, edge-case hardening, and future upgrades to revisit across Phases 0–5 and post-`v5.0`.

---

## 1. Per-Blood-Release Watch Checklist (Run on Every Compiler Bump)

### A. Compiler, Toolchain & Language Churn
- [ ] Pin and record the exact version in `workspace.blood` and the Watch Log table below.
- [ ] Run `blood check` + `blood test` + `blood build` across all workspace packages; note any syntax/stdlib/macro breaking changes.
- [ ] Verify `@derive` macros (JSON, CLI, HTTP, `sql.Row`) produce identical schemas and wire formats.
- [ ] Check `blood pkg` / dependency resolution & reproducibility (verify lockfile / tag pinning still works offline or from clean cache).
- [ ] Confirm `std.Unsafe` / `ffi` opt-in remains denied across Pure Blood packages (zero hidden native leaks).
- [ ] Check incremental compile times and cold-start / binary size regressions vs prior Blood version.

### B. Database & Storage (`bsqlite`) Safety Check
- [x] Open a real legacy **SQLite v11** `musememory` `memory.db` (copied fixture — never live `.memory/`). *(2026-12-29: 15.4 MB copy opened with `memory_vec` intact; `user_version=11`, `tables=23`, `memories=3927`, `fact_provenance=0` in 14 ms.)*
- [x] Verify **WAL mode** + concurrent multi-agent readers & writers (stress test: 2+ OS processes writing simultaneously; watch for the previously reported WSL x64 concurrent-initial-WAL bug and Linux lock races). *(2026-12-29 Linux x86_64: 4 parallel OS processes × 250 inserts = `wal_total=1000`, zero errors/lost writes.)*
- [ ] Verify `busy_timeout` behavior under write contention (no spurious `SQLITE_BUSY` drops or corrupt pages). *(Passed at `10000ms` on 4-proc test; re-check under sustained heavy contention + `SIGKILL`.)*
- [ ] Verify `PRAGMA user_version` read/write and crash recovery after killing a writer mid-transaction (`SIGKILL` replay test).
- [x] Verify **FTS5 BM25** support (or verify Pure Blood inverted-index fallback stays bit-for-bit deterministic and fast on 10k entries). *(`bsqlite 0.1.0` supports `unicode61`, `porter`, external-content, weighted `bm25()`; **does NOT support `UNINDEXED` columns, `trigram` tokenizer, `DELETE FROM <ext-content>`, or `VALUES('rebuild')`**. Blood-native schema omits `id UNINDEXED`, joins `memories` by `rowid`, and rebuilds FTS via drop+recreate+insert.)*
- [ ] Verify read-only SQL safety (`PRAGMA query_only = ON` / `setAuthorizer` / defensive mode equivalent) for `memory_context(action="query")`. *(`Database.open` rejected `PRAGMA user_version = 99` with `.Err(.Transaction)`.)*
- [x] Verify `-wal` and `-shm` sidecar files **inherit parent/main DB POSIX ACL masks** and never trigger `chmod 0600` mask collapse (`mask::---`). *(**FOUND 2026-12-29:** `std.sys.Fs.make_dir_all` preserves `mask::rwx`, but `std.sys.write_text` creates `0600` (`mask::---`, `#effective:---`) and `bsqlite.Database.open_rw` creates `0644` (`mask::r--`, `#effective:r--`). Phase 1 MUST pre-create files with `0o666` before writing/opening.)*
- [ ] Benchmark MessagePack / Protobuf record encode/decode speed and disk size vs legacy YAML mirror.
- [x] Verify `bsqlite` handles invalid/non-string/NULL parameter binds safely (no panic/crash — `T-501` regression). *(Passed: NULL bind stored/read cleanly; arity mismatch rejected as `.Err`.)*

### C. Cryptography, TLS & Vibeguard Security Check
- [x] Check `anomalyco/blood` release notes for any **external security audit** of crypto/TLS modules (until audited, `memory doctor` must keep emitting an explicit unaudited-crypto warning for enclave vaults and signed sync packets). *(Still **unaudited** in `0.0.26`.)*
- [x] Verify **SHA-256** output matches Node/Rust/OpenSSL test vectors byte-for-byte (critical for `content_hash`, `originals/` handles, and `audit.jsonl` hash-chain continuity across TS → Blood `memory upgrade`). *(Matched Node for `""`, `"abc"`, `"musememory"`.)*
- [ ] Verify **Ed25519** signing/verification matches existing TS-signed `SyncPacket`s and attestation fixtures. *(Self-roundtrip + tamper rejection passed; cross-impl TS vector parity pending Phase 1.)*
- [ ] Verify **AEAD** (AES-GCM / ChaCha20-Poly1305) decrypts existing TS-created encrypted enclave vaults without loss or truncation. *(AES-256-GCM seal/open + AAD tamper rejection passed; cross-impl TS vault parity pending Phase 1.)*
- [ ] Verify **CSPRNG** source (`getrandom` / OS entropy) and constant-time comparison helper for HTTP bearer tokens.
- [ ] Verify **TLS** certificate validation rejects expired/self-signed/mismatched hosts on opt-in LLM calls and `memory upgrade` downloads.
- [ ] Re-run the full Vibeguard secret-scanning corpus (8 rule families + false-positive checks) and prompt-fencing injection tests.

### D. Platform, CI & Wasm Target Check
- [x] Linux `x86_64` build + test + binary execution. *(`10/10` native tests pass; release spike binary = `5.2 MB`.)*
- [ ] Linux `arm64` build/cross-compile check (when CI runner/target available).
- [ ] macOS `arm64` (+ `x86_64` if supported) build + test.
- [ ] **Windows status:** check if native Windows moved past experimental (MSVC/SDK) vs WSL-only requirement.
- [x] **Wasm target:** compile playground spike to `.wasm`, record raw + gzipped size, verify browser load + memory growth bounds. *(Compiled `wasm32-unknown-unknown --release --opt z --emit cdylib`: **2,843 B raw / 1,606 B gzipped**; browser load check pending Phase 4.)*

### E. Permissions, Concurrency & MCP/HTTP Contract Check
- [x] Run POSIX ACL preservation suite (`user:<peer>:rwx`, `mask::rwx`, `default:mask::rwx`, unreadable store `EACCES` diagnosis + safe `setfacl` remediation). *(2026-12-29: `musememory-blood doctor` verified `aclMask: "rwx"` healthy and `mask::---` → `DAMAGED` + exact `setfacl` fix + exit code `1`.)*
- [ ] Verify `memory` store lock (`.lock` / `.lock.reap` nonce + PID stale reap) survives crash/race tests without breaking a live holder.
- [x] Verify MCP stdio handshake (`initialize`, `tools/list` = exact **12** lean tools, `tools/call`) and Streamable HTTP (`Origin` deny-by-default, `Host` allowlist, bearer auth, `403` preflight). *(2026-12-29: live `musememory-blood mcp` stdio pipe passed `readonly`=7 / `core`=11 / `full`=12, `capture`→`search`→`health` with `structuredContent`; live `musememory-blood studio` TCP server verified `403` Origin guard, `201` propose, `200` search, `200` MessagePack export, `200` SSE, and `12`-tool Streamable HTTP `POST /mcp`.)*
- [ ] Verify all **7 `RO` tools** still refuse to compile if given `FsWrite` / `DbWrite` / `Process` effects.
- [ ] Verify `memory upgrade --dry-run`, `MUSE_UPGRADE_REEXEC=1`, backup-first migration, checksum/signature check, and zero-loss count + `content_hash` parity.

### F. Website SSG (`blood/packages/site`) Check
- [x] Build all 7 routes (`index`, `docs`, `compare`, `benchmarks`, `agents`, `playground`, `404`) + `llms.txt` + `llms-full.txt` from `claims.json`. *(2026-12-29: `musememory-blood site build` emits 10 files / 57,985 B in **4 ms**.)*
- [x] Verify all `/musememory` base-path links resolve (zero broken links or root-relative leaks). *(2026-12-29: automated HTML href/src audit passed across all 7 routes.)*
- [ ] Verify visual/accessibility parity (axe-core zero critical/serious, keyboard focus, contrast, mobile breakpoints). *(Structural checks pass — skip-link, `:focus-visible`, anti-FOUC, zero-CLS `Inter-Fallback`, `@media print`, `prefers-reduced-motion`, `aria-live`; live browser/axe-core QA `NOT RUN`.)*

---

## 2. Blood Release Watch Log

| Blood Version | Date Checked | Platform | `bsqlite` Status | Crypto Audit | Windows | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `0.0.26` | 2026-12-29 | `linux-x86_64` (`clang 19.1.7`, `lld 19.1.7`) | **GO:** `34/34` native tests pass (Phases 0–4); opened 15.4 MB legacy `v11` DB (`vec0` intact, `3927` memories, 14 ms); 4-proc WAL stress = `1000/1000` rows; `T-501` NULL/arity safe. **Limits:** no `UNINDEXED` FTS5 cols, no `trigram`, creates `memory.db` as `0644` (`mask::r--`) | Unaudited (SHA-256 matches Node; Ed25519 + AES-GCM roundtrip pass; surfaced by `doctor`) | Experimental | `musememory-blood` release binary = **`6.1 MB`** stripped (incl. `mcp`, `cli`, `studio`, `site`), cold start **`2 ms`**, SSG build **`4 ms`** (10 files / 57.9 KB); `blood/wasm/` = **`2,934 B` raw / `1,646 B` gz**; ACL-safe `0o666` pre-creation active |

---

## 3. Prioritized Later & High-Value Tasks Backlog

### P0 — Critical Before Any Dogfooding / Production Cutover
- [x] **Atomic `memory upgrade` E2E test harness:** real TS `v3.7.1` `.memory/` fixture → Blood binary swap → backup verification → zero-loss count + `content_hash` parity → simulated failure rollback. *(2026-12-29: verified on copied 15 MB `v11` store inside POSIX ACL dir: `doctor` → `--dry-run` zero-write → `upgrade` `3927->3927`, `missing_hashes=0`, `extra_hashes=0`, `11 MB` output, `mask::rw-` preserved → live stdio MCP `search("sqlite")` `9` hits / `abstained=false` → `--rollback` restored `memory.db` w/ `mask::rw-`.)*
- [ ] **Multi-process WAL stress test:** 4+ concurrent agent processes writing/reading via `bsqlite` for 1,000+ ops without lost writes, corruption, or hung locks.
- [x] **Signed release pipeline:** `.github/workflows/blood-release.yml` builds `linux-x64`, `linux-arm64`, `darwin-arm64`, Blood SSG site, and `playground.wasm` with CycloneDX SBOM, `SHA256SUMS`, and keyless Cosign bundles (tag-gated strictly to `v5.*` major releases). *(First live cross-platform CI run executes on dispatch / `v5.0.0` tag.)*
- [x] **Distribution locked — Option A (100% dependency-free):** npm launcher & `optionalDependencies` **dropped** per principal decision; `blood/install.sh` delivers the standalone native binary with fail-closed SHA-256 + optional Cosign verification. **Major release only** — held until full port & bug fixes settle.
- [ ] **Decision gate on crypto:** if Blood crypto remains unaudited at Phase 3, decide whether to keep enclave/signing marked `experimental/unaudited` with a clear `doctor` notice or introduce a single optional audited OS/C crypto backend.
- [ ] **Decision gate on `bsqlite` fallback:** if Phase 0 finds a data-safety or concurrency blocker in `bsqlite`, re-evaluate Track 1 (`Turso` MVCC + Tantivy FTS + native vectors) vs waiting for `bsqlite` fixes.

### P1 — High-Value Engine & Upgrade Improvements
- [ ] **Pure-Blood inverted BM25 index** with code-aware tokenization (camelCase, snake_case, dotted paths, `C#`/`F#` preservation, plural normalization) if `bsqlite` lacks full FTS5 parity.
- [ ] **Pure-Blood quantized vector KNN** (`i8` / `1-bit` binary Hamming prefilter + exact float32 rerank) so semantic search stays fast and tiny without `sqlite-vec`.
- [ ] **Content-addressed compressed `originals/` store** (SHA-256-16 handle + compression + automatic TTL/size sweep + fail-closed secret rejection).
- [ ] **Lock-free / conflict-free `CURRENT` state:** evaluate a small Blood-native CRDT/op-log (inspired by Loro semantics) to replace fragile line-merging for concurrent agent constraints and handoffs.
- [ ] **Formal `pkg/verify` model checking** of the 7-state memory lifecycle graph (`candidate`, `confirmed`, `superseded`, `stale`, `rejected`, `conflicted`, `archived`/tombstone) and `memory upgrade` state machine.
- [ ] **`std.Tape` property-based tests:** normalized scorer always in `[0, 1]`, secret scanner never leaks generated tokens, compression always `<=` original or passes through cleanly, bi-temporal `--as-of` monotonicity.
- [ ] **Incremental `memory export --md` / `--okf`:** fast on-demand human/Git-readable dump replacing eager dual-write YAML mirrors.
- [ ] **Auto-migrate legacy `MUSE_MCP_PROFILE` values** in agent configs during `memory upgrade` (`coding`/`debugging`/`review`/`architecture`/`maintenance` → `core` or `readonly`, printing exact diff before applying).
- [x] **Zero-downtime `memory doctor --json`** machine-readable health report including Blood compiler/engine version, crypto audit flag, ACL mask status, and migration receipt. *(2026-12-29: shipped in `blood/packages/cli/doctor.blood` and verified on healthy + ACL-damaged temp stores.)*

### P2 — Website, Playground & Developer Experience
- [x] **Pure Blood Studio Dashboard UI upgrade (`muse-design` + `muse-webdev`):** redesign and rebuild the embedded Studio web dashboard in Pure Blood (`blood/packages/server/dashboard.blood`) using the **`muse-design`** and **`muse-webdev`** skills — shared brand tokens, semantic BEM, anti-FOUC, zero-CLS `Inter-Fallback`, WCAG 2.2 AA landmarks/focus/labels, all 7 UI component states (loading skeleton, empty, filtered-zero, error+retry, focus, disabled, `<640px` mobile stack), live SSE status pill, Vibeguard capture drawer, `@media print`, and strict CSP headers. *(2026-12-29: shipped & verified live over TCP; browser visual QA `NOT RUN`.)*
- [x] **Pure Blood SSG (`blood/packages/site`)** replacing Astro across all 7 routes + `llms.txt` / `llms-full.txt` + SVG figures directly from `claims.json`. *(2026-12-29: builds 10 files in **4 ms**; wired via `musememory site build`.)*
- [x] **Browser Blood Wasm Playground:** `blood/wasm/` compiles cleanly to `2,934 B` raw / **`1,646 B` gzipped** (`0` lint findings) covering `sk-`, `ghp_`, `github_pat_`, `AKIA`, `npm_`, `xoxb-` + query overlap. *(Live browser load check pending GitHub Pages deploy.)*
- [ ] **Interactive benchmark dashboard page** comparing TS/Bun `v3.7.x` vs Pure Blood (cold start, recall p50/p95, RSS, binary size, Wasm gzipped size, 10k hybrid search).
- [ ] **Remove Astro/Node website build deps from CI** once Blood SSG passes visual/a11y parity (`site:qa`) and GitHub Pages deploys cleanly.
- [ ] **Update `test/marketing_claims.test.ts` (or Blood equivalent)** to validate `blood/packages/site` templates instead of `.astro` files.
- [ ] **Fuzz testing harness** for MCP JSON-RPC parser, SQL `memory_query` read-only guard, YAML/OKF v0.2 importer, and legacy SQLite v11 upgrade importer (protecting against malformed/hostile input).
- [x] **Single-command `memory upgrade --rollback`** helper restoring `.memory/.backup-pre-blood-<ts>/` cleanly if a user wants to revert after upgrading. *(2026-12-29: shipped in `blood/packages/cli/upgrade.blood` and tested end-to-end.)*
- [ ] **Pre-upgrade disk-space check** in `memory upgrade` (ensure free space >= 2× `.memory/` size before snapshotting backup).

### P3 — Nice-to-Have / Future Opportunities (Post-Cutover)
- [ ] **Eval harness in Blood** reusing the frozen golden corpus + adversarial exposure metrics (`stale_exposure`, `poison_exposure`, `foreign_exposure`, paired bootstrap CIs).
- [ ] **Studio desktop widget (`apps/widget`)** follow-up: confirm Tauri 2 tray app launches Blood `musememory studio --dir ... --port 0` identically; optionally explore Blood's native GPU UI library long-term.
- [ ] **Differential shadow mode CLI (`memory bench-parity`)** comparing TS vs Blood outputs/rankings/receipts on the same `.memory/` fixture during pre-release soak testing.
- [ ] **External `muse-skills` sync check** once any CLI flag or `MUSE_*` env var changes during Blood port (keep `memory_context`, `memory_capture`, `memory_lifecycle_write` contract stable).
- [ ] **Revisit post-1.0 Blood ecosystem packages:** central package registry migration (replacing git-tag pinning), audited TLS/crypto release, native Windows CI runner.
- [ ] **Cleanup retired TS/Bun artifacts** (`src/`, `bin/`, `crates/muse-core`, `bun.lock`, `apps/website/*.astro`) ONLY after `v5.0` cutover + dogfood soak period pass 100%.
- [ ] **Separate repo housekeeping:** decide whether to push or discard local `dev` commit `fbd5f8b` (`Readme update`) and pull local `/home/harsh/projects/github/muse-skills` (`53adc13` → `origin/dev`).

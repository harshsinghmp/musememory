# musememory Pure Blood Port (`v4.x.x`)

> **Single source of truth** for the Pure Blood **`v4.2.0`** release (`v4.0.0` landed via PR #668, #670, #671, #672; `v4.0.1` patch via PR #679–#683; `v4.1.0` shipped PR #684; `v4.1.1` hotfix added PR #686 hardening; `v4.2.0` adds universal auto-capture, shared session ledger, Studio SOW refresh, `blood-resource.json`, Pure Blood-only cutover, and restored `dev → main` workflow).
> Upgraded from **`v3.7.1`** → **`v4.0.0`**; **`v4.1.0`** added the cited L0 hot cache, partial-word recall, duplicate-title hint, and single-page dark blood website on Blood `0.0.30`. **`v4.1.1`** hardens hot-cache citations, adds multi-word substring fallback, adds `memory://hot` and Studio Hot Cache, retires the legacy Astro workspace, aligns brand/SEO previews, and fixes the release site pipeline.
> Last verified: **2027-01-02** on **`linux-x64`** with **Blood `0.0.30 (#b47e811c)`** + OpenSSL 3 `libcrypto` (`crypto_shim.c`) (P2 legacy cleanup: check/lint/test 57/57, site QA 21/21) *(previous `v4.0.0` release verified 2026-12-30 across `linux-x64`, `linux-arm64`, and `darwin-arm64` on Blood `0.0.26 (#9278c48e)`)*.
> Studio SOW refresh verified: Blood `check`, `lint` (0 warnings), `test` **57/57**, Studio browser QA **17/17** (tabs, filters, copy, responsive 1440/390/320, axe 0 critical/serious, clean console), site QA 21/21.

---

## 1. Locked Decisions

| Decision | Choice | Why |
| :--- | :--- | :--- |
| **Version** | **`v4.2.0`** | Minor Pure Blood release. Published on [GitHub Releases](https://github.com/harshsinghmp/musememory/releases/tag/v4.2.0) with signed assets. |
| **Language & runtime** | **Pure Blood + OpenSSL 3 `libcrypto` shim** | Single compiler across core engine, storage, MCP server, CLI, Studio API/UI, website SSG, and Wasm playground; audited OpenSSL 3 `libcrypto` via `crypto_shim.c`. |
| **Distribution** | **Option A: no-JS-runtime native binary** | No npm launcher, no `optionalDependencies`, no Node or Bun runtime; dynamically links system OpenSSL 3 `libcrypto` and standard system libraries. Shipped via GitHub Releases + [`blood/install.sh`](./install.sh) (`SHA256SUMS` fail-closed + optional Cosign). |
| **MCP surface** | **12 lean tools, 3 profiles** (from `dev` #667) | `7 RO` + `4 W` + `1 DEST`; profiles `readonly` (7), `core` (11), `full` (12); `openWorldHint: false` on all 12. No legacy 130-tool aliases or 7-profile names. |
| **Data guarantee** | **Zero-loss `memory upgrade`** | Replaces the TS/Bun app with the native Blood binary without losing any learned memory, provenance, constraints, user profile, case file, or POSIX ACL mask. |

---

## 2. Workspace Layout & Typed Effects

```text
blood/
├── workspace.blood              # Pinned toolchain 0.0.30 + centralized transitive grants (source: .Blood)
├── package.lock                 # Pinned: bsqlite, msgpack, jsonrpc, mcp, html, http, schedule, tls, tls.io
├── install.sh                   # Option A POSIX installer, no JS runtime (SHA-256 + optional Cosign)
├── README.md                    # This file (sole Blood port document)
├── packages/
│   ├── core/        (caps: [])  # 7-state types, 12 ToolSpecs, v1 schema (user_version=1001), parity structs
│   ├── setup/                   # Shared session ledger, harness detection/status, JSON/YAML/TOML merge contracts
│   ├── security/                # Vibeguard (8 rules, ReDoS-free), prompt fencing, ACL-safe 0o775/0o666, crypto
│   ├── storage/                 # bsqlite WAL + FTS5, MessagePack hot records/export, backup, v11 importer
│   ├── retrieval/   (caps: [])  # T-504 sanitize, 256-dim trigram + i8 cosine KNN, T-616 abstention, T-617, RRF
│   ├── cognition/   (caps: [])  # 7-state transition machine, bi-temporal check, ClaimSnippet contradiction check
│   ├── context/                 # T-612 consumer budgets, CURRENT.md parser/renderer, ACL-safe atomic save
│   ├── mcp/                     # 12 lean tools, full|compact|lazy, describe, HTTP guards, stdio loop, full handlers
│   ├── server/                  # Studio HTTP/SSE API + Streamable HTTP /mcp + upgraded Dashboard UI (CSP)
│   ├── site/                    # Pure Blood SSG (single-page site under /musememory/, llms.txt, llms-full.txt)
│   └── cli/                     # Unified binary: mcp, doctor, upgrade, studio, site build, connect (--auto lifecycle), init, sessions, hooks (JSON/Cline/OpenCode), harvest, ingest
└── wasm/                        # Zero-cap wasm32-unknown-unknown playground module (muse_playground_wasm)
```

**Effect-enforced safety:** Blood's compiler checks capabilities statically. All 7 `RO` tools open SQLite read-only (`open_ro_db`), `query` rejects non-read statements, and `retrieval`, `cognition`, and `core` declare `caps: []` (zero I/O, zero network, Wasm-ready). All 12 MCP tools stay zero-network (`openWorldHint: false`).

---

## 3. Storage & Verified Blood `0.0.30` Findings

Hot machine state is separated from human/Git views:
- **Primary DB:** `bsqlite 0.1.0` (`memory.blood.db`, WAL mode, `busy_timeout = 5000ms`, `user_version = 1001`).
- **Hot records / export:** built-in **MessagePack** (`muse.storage.export_memories_msgpack`, length-prefixed stream with per-record round-trip check), replacing eager per-entry `.memory/memories/*.yaml` writes. Human/Git views are generated on demand (`memory_sync_read(action="export")`).
- **Cited L0 hot cache:** `hot_cache` (created additively on `user_version = 1001` stores) holds scoped `key`/`value` facts with mandatory `refs_json` citations, optional `ttl_seconds`, and invalidation history (`superseded` versions are retired, never deleted). `cache_set` validates every ref: it must be a live, non-deleted memory ID or an explicit external anchor (`doc:`, `file:`, `url:`, `session:`, `anchor:`, `http://`, `https://`). `memory_state_write(action="cache_set"|"cache_invalidate")`, `memory_state_read(action="cache_get")`, `memory_context(action="session")`, the fenced `memory://hot` resource, and Studio `GET /api/hot-cache` with its Hot Cache tab expose active facts alongside `CURRENT.md` constraints.
- **Partial-word recall & duplicate-title hint:** `search_substring` recovers partial words when FTS5 tokenization misses (e.g. `migr` → `migration`) and now also handles multi-word queries where every term appears as a substring. Structured output reports `mode: "substring"`; both FTS and substring paths hide tombstoned rows. `find_same_title` adds a non-blocking `sameTitleAs` hint to `memory_capture`.
- **Future research notes (non-blocking):** if `bsqlite` ever hits a blocker in a future release, Turso (MVCC + Tantivy + native vectors), `redb`/`libmdbx` + Tantivy + USearch, and Loro CRDTs for conflict-free `CURRENT` state remain documented fallback options. *(Removed competitor attribution phrasing from active docs to keep the single-ledger rule.)*

### Universal auto-capture (unreleased on `main`)

Automatic capture is opt-in, fail-open, zero-daemon, and independent of `AGENTS.md`:

- `musememory init [--dir <path>] [--json]` creates the store directory, Blood SQLite schema, and `CURRENT.md` only when missing; idempotent and non-overwriting.
- `musememory hooks run` reads a host hook JSON payload from stdin or `--payload`, resolves the nearest initialized store (`.memory/`, `.musememory/`, `.muse-memory/`) from `--dir`/payload workspace/`PWD`, extracts deterministic durable units and `transcript_path` content, strips injected memory-context blocks, blocks secrets with Vibeguard, deduplicates candidates by content hash, records a shared `.memory/sessions.json` summary even at zero units when a store resolves, and exits 0 with one JSON status line. Malformed input or a missing store produces zero writes.
- `musememory hooks install|uninstall|status` follows ADR-006: explicit `--settings` wins, explicit `--harness` is the only way to reach a harness path, otherwise project `.agents/hooks.json` when `.agents/` exists or `~/.agents/hooks.json`. Installers merge only entries carrying the `musememory hooks run` marker and preserve user hooks/unknown keys. JSON targets: `claude`, `codex`, `gemini`, `cursor`; `--harness cline` writes executable scripts for `TaskStart`, `TaskResume`, `TaskCancel`, `TaskComplete`, `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Notification`, and `PreCompact` into the detected `.clinerules/hooks/`, `~/Documents/Cline/Hooks/`, or `~/.cline/hooks/` directory (`MUSEMEMORY_CLINE_HOOK` marker, chmod executable, refuses to overwrite user hooks); `--harness opencode` writes a fail-open v1/v2 plugin at `~/.config/opencode/plugins/musememory.js` that spawns `harvest` on session completion/failure/interrupt/idle (set `MUSEMEMORY_BIN` if `musememory` is not on `PATH`).
- `musememory harvest` incrementally processes whole-file JSON/JSON arrays, JSONL, and plain-text transcripts (`--file`), OpenCode SQLite sessions (`--session <id> --source opencode`), Cursor JSONL + read-only SQLite chats (`~/.cursor/chats`), Gemini whole-file JSON chats, Cline task history paths, Codex `cwd`/session metadata, and Copilot/Pi session ids from metadata/path. It uses the hash+mtime ledger in `.memory/harvested-transcripts.json` plus the shared `.memory/sessions.json` summary ledger; `--json`, `--dry-run`, and `--force` are supported.
- `musememory sessions [list|show] [--dir <path>] [--session <id>] [--harness <id>] [--json]` reads the shared ledger; `memory_context(action="search"|"recall"|"ranked")` accepts `session_id` and `harness` filters applied in SQL to FTS5, substring, and vector paths (no unfiltered vector fallback while filtered).
- Capability boundary: native JSON hook installers cover Claude/Codex/Gemini/Cursor, Cline executable hooks cover Cline, the plugin bridge covers OpenCode/T3 Code, transcript harvest covers Claude/Codex/Gemini/Cursor/Cline/Aider/OpenCode/Copilot/Pi plus shared Antigravity directories, and Aider/Goose/Hermes/Reasonix receive merge-only MCP wiring. Every other IDE/bot/CLI/ADE runner uses `musememory ingest`; see [`docs/harness-capability-matrix.md`](../docs/harness-capability-matrix.md) and [`docs/ingest-adapter-contract.md`](../docs/ingest-adapter-contract.md). `hooks`/`harvest` never create a store, call a model, or start a daemon.
- `musememory ingest` is the canonical project/session contract for custom IDEs, bots, webhooks, and CLIs: JSON stdin/`--payload`/`--file`, optional `session_id`/`harness`/`agent`/`event`, `harness:`/`agent:` tag provenance, shared `.memory/sessions.json` ledger, and cross-harness content-hash dedup into the same project store.
- `musememory connect --auto [--with-hooks] [--only <csv>] [--init] [--status] [--uninstall|--disconnect]` detects installed harnesses by config dir/file or executable on `PATH`, and merge-writes MCP entries for JSON profiles, Aider/Goose/Hermes YAML, and Reasonix TOML. It preserves user content, supports selected wiring, idempotent project init, non-mutating status, and merge-safe unwiring; `doctor` reports detected/wired/unwired harnesses. `blood/install.sh --auto-wire` / `--wire <csv>` / `MUSEMEMORY_AUTO_WIRE=1` are explicit opt-ins; full steps live in [`docs/install.md`](../docs/install.md).
- MCP wiring is a tool surface, not a conversation observer: automatic capture runs through hooks/plugin/`ingest`/`harvest`; MCP-connected agents can call `memory_capture` directly. Hosts with no hooks/extensions/logs call `ingest`/MCP or run `harvest` manually/scheduled; zero-daemon edge cases and opt-in scheduling guidance are in the capability matrix.
- Studio SOW refresh: shared `muse.setup` contracts (`session_ledger`, `harness` status, JSON/config merge helpers), read-only Studio APIs (`/api/sessions`, `/api/harnesses`, `/api/setup/status`), session/harness memory filters, and Studio **Sessions / Harnesses / Setup** tabs with copyable “Give it to your agent” setup steps, zero-daemon guidance, responsive states, and tests.
- Covered by Blood tests (57 passing): unit extraction/injected-context stripping, raw JSON merge preserving user config, YAML/TOML merge/unwire, store resolution home guard, fail-open/secret blocking/content-hash dedup, ADR-006 install/uninstall idempotence, Cline executable hooks, shared session ledger, sessions CLI, retrieval filters, whole-file JSON/SQLite/Cursor/Cline/Codex/Copilot/Pi harvest adapters, OpenCode SQLite fixture, generated plugin spawning `harvest`, canonical `ingest`, binary/PATH detection, and `connect --auto` lifecycle (`--only`, `--init`, `--status`, `--uninstall`).

**Verified Blood `0.0.30` quirks already handled in code:**
1. **POSIX ACL mask collapse:** `std.sys.Fs.make_dir_all` preserves `mask::rwx`, but `std.sys.write_text` creates `0600` (`mask::---`) and `bsqlite.Database.open_rw` creates `0644` (`mask::r--`). **Fix:** pre-create DB and `-wal`/`-shm` sidecars via `open_mode_os(..., 0o666)` and write atomically via `AtomicFile.create(path, 0o666)` — **zero `chmod`, zero `chown`**.
2. **FTS5 DDL limits in `bsqlite 0.1.0`:** supports `unicode61`, `porter`, external-content, and weighted `bm25()`; does **not** support `UNINDEXED` columns, `trigram` tokenizer, `DELETE FROM <ext-content>`, or `VALUES('rebuild')`. **Fix:** Blood-native `memories_fts(title, content, tags, content='memories', content_rowid='rowid', tokenize='porter unicode61')` joined on `rowid`; `rebuild_fts` drops, recreates, and re-inserts from `memories`.
3. **Crypto backend (upgraded 2026-12-30):** All cryptographic primitives (`sha256`, `constant_time_eq`, `ed25519_*`, `aead_seal`/`aead_open`, `RAND_bytes`) now route through **OpenSSL 3 `libcrypto`** via the minimal FFI shim `blood/packages/security/crypto_shim.c`, replacing Blood's unaudited `std.crypto`. `musememory doctor` reports `audited (OpenSSL 3 libcrypto via FFI)`. Cross-implementation parity vs Node/Bun `node:crypto` is verified byte-for-byte. *(Blood's optional `pkg/tls` is unused — Studio binds loopback HTTP by default.)*

---

## 4. Upgrade Contract (`v3.7.1` TS/Bun → `v4.0.0` Pure Blood)

```text
1. Pre-flight (read-only)   — Inspect ACL masks (no chmod/chown). Abort store with exact setfacl fix if damaged.
2. Backup snapshot          — Copy store into .memory/.backup-pre-blood-<stamp>/ + MANIFEST.sha256 (0o666).
3. One-way read-only import — Read legacy SQLite v11 memory.db (all 10 tables verbatim); rebuild FTS5 from scratch.
4. Parity gate              — Assert row counts + total content_hash set match 100%; remove staging on mismatch.
5. Atomic swap & rollback   — Rename staging -> memory.blood.db; keep backup intact for `musememory upgrade --rollback`.
```

- **Install:** `sh blood/install.sh [--version <tag>] [--dir <bin-dir>] [--dry-run] [--auto-wire] [--wire <csv>]` (verifies `SHA256SUMS` fail-closed; optional `cosign verify-blob`; installs `musememory` + `memory` symlink; plain install does not touch harness configs; `MUSEMEMORY_AUTO_WIRE=1` / `MUSEMEMORY_WIRE` env equivalents). Direct curl and clone instructions live in [`docs/install.md`](../docs/install.md).
- **Release workflow:** [`.github/workflows/blood-release.yml`](../.github/workflows/blood-release.yml) runs strictly on **`v4.*`** tags or manual `workflow_dispatch` (builds `linux-x64`, `linux-arm64`, `darwin-arm64`, SSG site, `playground.wasm`; generates `SHA256SUMS`, CycloneDX SBOM, and keyless Cosign bundles).
- **Guardrails:** `MUSE_UPGRADE_REEXEC=1` prevents infinite re-exec loops; `--dry-run` performs zero writes; legacy `MUSE_MCP_PROFILE` names (`coding`, `debugging`, `review`, `architecture`, `maintenance`) trigger explicit migration hints to `core` or `readonly`.
- **Deliberately dropped (forward-only):** 130 flat MCP tool names, 7 legacy profiles, TS/JS library exports (`dist/index.js`), npm `optionalDependencies` launcher, eager YAML dual-write mirrors.

### Retiring stale legacy files after migration (manual)

`musememory upgrade` intentionally leaves `memory.db`, `.memory/memories/`, and `.memory/.backup-pre-blood-<stamp>/` in place so `musememory upgrade --rollback` stays reversible. There is no automated `--prune` / `--retire-legacy` command yet; once your `v4.0.0` soak is complete and **no legacy `v3.x` binary or MCP client is still running**:

1. **Verify the Blood store is healthy and complete:**
   ```sh
   musememory doctor --dir <project> --json
   ```
   Confirm `healthy: true`, `schemaVersion: 1001`, `dbPath` ends in `memory.blood.db`, `aclDamaged: false`, and `memoryCount` matches your pre-upgrade count.
2. **Confirm a verified backup snapshot exists:**
   Check `.memory/.backup-pre-blood-<stamp>/MANIFEST.sha256` is present and holds `memory.db` and `memories/`. Keep this directory until your soak window ends.
3. **Retire only the stale legacy runtime artifacts:**
   - `.memory/memory.db` (plus `-wal` / `-shm` sidecars if present) — superseded by `.memory/memory.blood.db`
   - `.memory/memories/` — legacy eager YAML dual-write mirrors (no longer read or written by Blood; use `memory_sync_read(action="export")` or MessagePack export on demand)
   - **Keep untouched:** `.memory/memory.blood.db*`, `CURRENT.md`, `USER.md`, `CORE.md`, `wiki/`, and any `.memory/.backup-pre-blood-<stamp>/` you still want for rollback.
4. **Remove the backup later (optional):**
   Once you are sure rollback is no longer needed, delete `.memory/.backup-pre-blood-<stamp>/`. *(Note: after deleting it, `musememory upgrade --rollback` can no longer restore `memory.db`.)*
5. **Re-check health:**
   ```sh
   musememory doctor --dir <project> --json
   ```
   Confirm `healthy: true` and unchanged `memoryCount`.

> **Tip:** Prefer moving `.memory/memory.db*` and `.memory/memories/` to an off-store archive before deleting outright, especially on POSIX ACL-shared stores (never run `chmod`, `chown`, or `git clean -fdx` against `.memory/`).

---

## 5. Verified Status (Phases 0–5)

| Phase | Scope | Status & Measured Evidence |
| :--- | :--- | :--- |
| **Phase 0** | Native + Wasm Go/No-Go spikes (archived & removed after promotion) | **DONE (GO)** — `10/10` pass; opened copied 15.4 MB `v11` DB (`3,927` memories) in **14 ms**; 4-proc WAL stress = **`1,000/1,000`**; `T-501` NULL/arity safe. |
| **Phase 1** | `core`, `security`, `storage` | **DONE** — Vibeguard 8 rules, fencing, ACL-safe `0o775`/`0o666`, backup + `v11` importer. |
| **Phase 2** | `retrieval`, `cognition`, `context` | **DONE** — zero-cap retrieval/cognition, T-504/T-612/T-616/T-617, `CURRENT.md` parser/atomic save. |
| **Phase 3** | `mcp`, `cli` | **DONE** — 12 lean tools, `readonly` (7) / `core` (11) / `full` (12), `full|compact|lazy`, `describe`, HTTP guards, stdio loop, `doctor --json`, `upgrade`, `connect` (52 agents). |
| **Phase 3b** | `server` + full MCP handlers + lint cleanup | **DONE** — Studio `/api/*` routes, SSE `/api/events`, Streamable HTTP `POST /mcp`, `Content-Length` TCP loop, MessagePack export wired, live TCP E2E pass. |
| **Phase 4** | `site` SSG + `wasm/` playground + Studio Dashboard UI | **DONE** — single-page dark blood site (`index.html`, `404.html`, `styles.css`, `llms.txt`, `llms-full.txt`, 5 files) built in **4 ms**; `/musememory/` links verified; zero-cap Wasm playground (`0` lint); Studio UI retains shared `site_stylesheet()` component system (BEM, 7 UI states, anti-FOUC, zero-CLS `Public Sans-Fallback`, SSE pill, CSP `default-src 'self'`). The legacy Astro workspace is retired; fonts and brand assets live under `assets/`, generators under `scripts/`, and the CI `blood` job gates the SSG in Chromium. |
| **Phase 5** | Option A installer, `v4.*` release workflow, real E2E | **DONE** — `blood/install.sh` `--dry-run` + workflow YAML valid; copied 15 MB `v11` → Blood `v1` E2E passed (`3,927 → 3,927`, `missing_hashes=0`, **11 MB** output, `mask::rw-` preserved, live stdio `search("sqlite")` = **9 hits / `abstained=false`**, `--rollback` clean). |

**Current workspace check (`v4.1.1` + auto-capture + Studio SOW on `main`):** `blood check --all-errors` → `ok: check` (all 11 packages) · `blood lint` exit 0 (0 warnings) · `blood test` → **57/57 native pass** · Single native ELF x86-64 binary (links `libcrypto.so.3`) · Cold start (`--version`) → **2 ms** · Site browser gate → **21/21** · Studio browser QA → **17/17**.

**Ecosystem metadata:** [`../blood-resource.json`](../blood-resource.json) declares the repository as a Blood resource (`blood-resource` manifest v1.2.0: CLI tool, tested Blood `0.0.30`, Linux/macOS/WASM platforms, install/usage commands, safety notes, and catalog links) for Awesome Blood / HOL discovery. It is descriptive metadata only and does not affect the build or runtime.

---

## 6. Blood-Release Watch Checklist & Pre-`v4.0` Backlog

Run this checklist on every `anomalyco/blood` bump until Blood stabilizes:

- [ ] Pin version in `workspace.blood` and record in the Watch Log below.
- [ ] Run `blood check --all-errors`, `blood test`, `blood lint`, and `blood build --release`.
- [ ] Re-verify `bsqlite` WAL concurrency, `SIGKILL` crash replay, `busy_timeout`, and `0o666` sidecar ACL masks.
- [ ] Re-check Blood release notes for external `std.crypto` / TLS audit status (keep `doctor` warning until audited).
- [ ] Re-verify Ed25519 / AES-256-GCM cross-implementation parity against TS `v3.7.1` fixtures and full Vibeguard rule corpus.
- [ ] Check `linux-arm64`, `darwin-arm64`, and native Windows status (currently experimental; WSL2 advised).

| Blood Version | Date | Platform | `bsqlite` | Crypto Audit | Windows | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `0.0.26` | 2026-12-29 | `linux-x86_64` | **GO** (`34/34` pass, `1,000/1,000` 4-proc WAL, `3,927/3,927` migration) | Unaudited (SHA-256 parity OK; surfaced by `doctor`) | Experimental | `2 ms` cold start, `4 ms` SSG, `0` lint warnings |
| `0.0.28` | 2026-12-31 | `linux-x86_64` | **GO** (`37/37` pass, `40/40` 4-proc WAL, `SIGKILL` recovery ok) | OpenSSL 3 `libcrypto` FFI (`crypto_shim.c`; kept over unaudited `crypto.awslc`) | Experimental | `2.8–3.1 ms` cold start, `3.6 ms` SSG, `6,549,784 B` binary (+22.6 KB), `3,116 B` / `1,782 B gz` wasm (+181 B raw), `0` lint warnings |
| `0.0.30` | 2027-01-01 | `linux-x86_64` | **GO** (`43/43` pass, `40/40` 4-proc first-create WAL, `80/80` `structuredContent`, `SIGKILL` recovery ok, `v11`→`v1` migration + rollback + Studio smoke ok) | OpenSSL 3 `libcrypto` FFI (`crypto_shim.c`; `crypto.awslc` remains unaudited) | Experimental | `~4 ms` cold start, `3.8 ms` single-page SSG, `5,815,096 B` binary, `3,116 B` / `1,782 B gz` wasm, `0` warnings *(upgraded `0.0.26` → `0.0.30`; `blood rewrite` reported `0 files would change`; cited hot cache + substring recall tests added)* |

**Open gates & verified QA receipts before tagging `v4.0.0`:**
- [x] **Automated WCAG 2.2 AA contrast + DOM a11y audit (2026-12-29):** all **20/20** dark & light token pairs pass `>=4.5:1` (caught & fixed light `--accent-warning` `#b45309` `4.44:1` → `#92400e`); all **7** SSG HTML routes + live Studio Dashboard pass `lang`, viewport, single `<h1>` (fixed Studio header `<span>` → `<h1>`), landmarks, skip-link, label-for pairing, SVG titles, and `/musememory/` link hygiene.
- [x] **Multi-process concurrent ACL soak test (2026-12-29):** 4 parallel `musememory-blood mcp` processes ran simultaneous writes + FTS reads on a copied 15 MB `v11` → `v1` POSIX ACL-shared store: **`writes=40/40`, `reads=40/40`**, `doctor --json` healthy (`memoryCount=3967`, `aclMask="rwx"`), `getfacl` intact (`mask::rw-`, `user:999:rwx #effective:rw-`). *(Cross-UID execution as Linux user `openbot` requires `sudo` password.)*
- [x] **External crypto/TLS audit check (2026-12-29):** confirmed `std.crypto` & `pkg/tls` remain **unaudited** per `anomalyco/blood` `SECURITY.md` (`v0.0.26`) — `doctor` notice kept.
- [x] **Obsolete artifact cleanup (2026-12-29):** consolidated 4 duplicate Blood docs into this file and removed implemented Phase 0 throwaway `blood/spike/`. *(Historical note: prior to `v4.0.0` cutover these artifacts stayed behind the Destructive Command Gate. The Astro workspace was removed post-`v4.1.0`; the remaining pre-Blood `src/`, `bin/`, `crates/muse-core`, Bun tests, generated docs, archives, and Docker/npm packaging were removed in the P2 cutover.)*
- [x] **Local rendered visual & DOM QA with `obscura v0.3.0` + `lightpanda 1.1.0-nightly` (2026-12-30):** zero Playwright/Chromium required. Verified all **7** SSG routes + live Studio Dashboard across **4** viewports (`320x640`, `768x1024`, `1280x800`, `1920x1080`) → **`32/32 PASS`**, `0` console/network errors, `0` overflows, `0` broken images, and visually inspected rendered PNGs (`1280x800` & `320x640` for both SSG index and Studio). Caught & fixed: CSS Color 4 `rgb(R G B / A%)` → `rgba(R, G, B, A)` (restored pill/tab legibility), `.kpi-grid` `repeat(4, minmax(0, 1fr))` responsive breakpoints (4-up desktop / 2-up tablet / 1-up mobile), `.hero` `minmax(0, 1fr)` + `.hero__install` Copy button clipping, and `.btn`/`.site-nav__badge` `white-space: nowrap`. *(Automated `axe-core` JS ruleset check can be added later in CI if desired.)*
- [x] **Consolidated 100% Pure Blood surface & parity hardening (2026-12-30):**
  - **Consolidation ratios vs TS `v3.7.1`:** `322` `.ts` files (~81.6k LOC) → **`60` `.blood` files (`9,260` LOC, -89%)** · `126` CLI `case` handlers → **`11` grouped CLI commands (-91%)** (`mcp`, `doctor`, `upgrade`, `studio`, `site`, `connect`, `memory`, `state`, `code`, `sync`, `version`) · `41` unique Studio `/api/*` routes → **`25` routes (-39%)** covering all legacy paths via 5 consolidated REST endpoints (`/api/{agents,sync,mesh,cognition,ops}`) · `2,318` tests → **`36` native tests** (incl. consolidated E2E + golden recall corpus).
  - **Zero-stub MCP + protocol parity:** eliminated all `"registered"`/`"acknowledged"`/outbox-only fallbacks in `dispatch.blood` and `handlers_ext.blood`; fixed `knowledge_statements` `NOT NULL` insert bug in `claim_record`; wired `originals/` + `memory_more`, `query_rows_json`, OKF `v0.2` export, pure-Blood cosine KNN embeddings, `reconcile_anchors`, `freeze_run`, `mesh_link`, `settings.json`, `HOT.md` rollup, `audit.jsonl`, and MCP `resources/{list,read}` + `prompts/{list,get}` (stdio & Streamable HTTP).
  - **Cross-impl crypto vectors + `SIGKILL` WAL + upgrade safety:** verified byte-for-byte parity vs Node/Bun `node:crypto` for SHA-256, AES-256-GCM seal/open, and RFC 8032 Ed25519 sign/verify; verified `SIGKILL` WAL crash recovery (`doctor --json` healthy, `memoryCount=1`); added 2× store disk-space check & legacy `MUSE_MCP_PROFILE` config notice to `upgrade --dry-run`.
  - **Verified:** `blood check --all-errors` → `ok: check` · `blood test` → **`43/43` pass** (v4.1.0 adds cited hot cache, partial-word recall, duplicate-title hint, and single-page dark site tests).
- [x] **First live cross-platform CI run & `v4.0.0` release publish (2026-12-30):**
  - `workflow_dispatch` run [`52746552681`](https://github.com/harshsinghmp/musememory/actions/runs/52746552681): **`4/4` pass** (`linux-x64`, `linux-arm64`, `darwin-arm64`, Pure Blood SSG site + `playground.wasm`). Caught & fixed upstream `install.sh` `0.0.28` drift (PR #671) and macOS Homebrew OpenSSL include path (PR #672).
  - Tag-triggered release run [`52747127117`](https://github.com/harshsinghmp/musememory/actions/runs/52747127117): **`5/5` pass** — signed & uploaded **20 assets** to [`v4.0.0`](https://github.com/harshsinghmp/musememory/releases/tag/v4.0.0) (`musememory-{linux-x64,linux-arm64,darwin-arm64}`, `SHA256SUMS` + `.bundle`, `blood-sbom.cdx.json` + `.bundle`, `bom.cdx.json` + `.bundle`, `playground.wasm`, 7 SSG HTML pages, `styles.css`, `llms*.txt`).
- [x] **Audited crypto backend swap (2026-12-30):** replaced Blood `0.0.26` `std.crypto` in `muse.security` with OpenSSL 3 `libcrypto` via `crypto_shim.c` (`EVP_sha256`, `CRYPTO_memcmp`, `RAND_bytes`, `EVP_PKEY_ED25519`, `EVP_aes_256_gcm`); `doctor` reports `audited (OpenSSL 3 libcrypto via FFI)`.
- [x] **10k-entry shadow migration, `std.Tape` property tests, and live Studio widget smoke test (2026-12-30):**
  - 10,000-entry `v11` → Blood `v1` shadow run: **`10,000/10,000` hashes matched (`missing=0, extra=0`)**, `user_version=1001`, full backup+migrate+FTS5 in **`1,369 ms`**, exact FTS5 counts (`openssl=1000`, `token_42=40`), `doctor --json` healthy (`audited (OpenSSL 3 libcrypto via FFI)`), cold CLI search in **`10 ms`** (`m_42`, `m_292`, `m_542`, ...).
  - `std.Tape` property test (`8/8` seeds native): SHA-256 determinism, `constant_time_eq` reflexivity, AES-256-GCM seal/open round-trip, tag-tamper fail-closed, and prompt-fencing bounds.
  - Live Studio HTTP smoke test matching `apps/widget/src-tauri/src/studio.rs` (`studio --port 0`): banner + `/api/health` + `/` pass; `cargo test` **`13/13` pass**.
  - **Cross-UID POSIX ACL soak test (`harsh` + `openbot` `uid=999`, 2026-12-30):** 4 concurrent workers (2 `harsh` + 2 `sudo -u openbot`) ran against a shared POSIX ACL store → **`40/40` writes, `40/40` reads**, `doctor --json` healthy (`memoryCount=41`, `aclDamaged=false`, `aclMask="rwx"`, `audited (OpenSSL 3 libcrypto via FFI)`), `getfacl` intact (`mask::rw-` on `memory.blood.db` and `CURRENT.md`). Caught & fixed 3 real bugs in `store.blood`: hyphenated FTS5 query quoting (`quote_fts_query`), transactional `BEGIN IMMEDIATE` `rebuild_fts`, and bounded `Busy` retry on `open_rw`/`open` + `busy_timeout`-first DDL skip fast path.
- [x] **Astro workspace retirement (`v4.1.1`):** `apps/website/` removed; shared fonts, brand assets, and showreel moved to `assets/`; generators and site QA moved to `scripts/`; `pages.yml` copies fonts from `assets/fonts/`; CI now runs Blood check/lint/test, `site:build`, and `site:qa` (Chromium + axe) instead of the Astro gate.
- [x] **P2 (completed 2027-01-02):** Retired the legacy TypeScript/Bun/npm surface (`src/`, `bin/`, `test/`, `crates/muse-core`, generated legacy docs/claims/schema, archives, comparison/research HTML, benchmarks, Docker files, legacy npm/CI workflows and scripts). `package.json` is now private dev-only QA/doc tooling; product implementation and runtime remain Pure Blood. `bun.lock` stays only for the dev QA/doc toolchain.
- [ ] **P3:** Evaluate post-1.0 Blood central package registry, audited TLS/crypto, and native Windows runner.

---

## 7. Quick Commands

```bash
export PATH="$HOME/.blood/bin:$PATH"
cd blood && blood check --all-errors && blood lint && blood test
blood build --release -o /tmp/musememory-blood packages/cli
/tmp/musememory-blood site build --out /tmp/muse-site
/tmp/musememory-blood hooks install --dir . --dry-run
/tmp/musememory-blood harvest --dir . --dry-run --json
sh blood/install.sh --dry-run
```

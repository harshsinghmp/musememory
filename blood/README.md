# musememory — Blood Language Port (`blood/`)

> **Status:** Active port branch (`feat/blood-port`) — **Pure Blood (Track 3) + Option A (100% dependency-free native distribution, major release only) locked; Phases 0–5 implemented — `34/34` native tests passing; release binary = `6.1 MB`, SSG build = `4 ms`, Wasm = `1,646 B` gz.**
> **Target language:** **Blood** ([blood-lang.org](https://blood-lang.org/), [`anomalyco/blood`](https://github.com/anomalyco/blood)) — pre-alpha (`v0.0.26`, Dec 2026).
> **Baseline:** `musememory` `origin/dev` (`371dd31`) — **12 lean read/write-separated MCP tools**, **3 profiles** (`readonly`, `core`, `full`).

## Locked Port Rules

1. **Forward-only — zero runtime backward compatibility:**
   - Do **not** carry legacy 130-tool aliases, old 7-profile names, deprecated CLI flags, or Bun/TS compatibility shims into the Blood port.
   - Target only the lean **12-tool** surface (`7 RO + 4 W + 1 DEST`) and **3 profiles** (`readonly`, `core`, `full`) already landed on `dev` (#667).
2. **Hard exception — learned memories must survive `memory upgrade`:**
   - Any user running the existing TS/Bun `musememory` (`v3.x` / `v4.x`) must be able to run `memory upgrade` once to replace the entire application with the native Blood binary **without losing any learned memory, provenance chain, constraint, user profile, case file, anchor, or POSIX ACL mask**.
   - Full contract: [UPGRADE-CONTRACT.md](./UPGRADE-CONTRACT.md).
3. **Pure Blood (Track 3 — zero Rust/C FFI target):**
   - Core engine, storage (`bsqlite` + native Blood binary formats), MCP server, CLI, Studio HTTP API, **and the website SSG (`apps/website`)** all target **Pure Blood**.
   - `crates/muse-core` is retired/absorbed once Blood parity lands; no external Rust/C storage shim unless a Phase 0 Go/No-Go spike hits a hard blocker.
   - Research & honest trade-offs: [STORAGE-RESEARCH.md](./STORAGE-RESEARCH.md).
4. **Effect-enforced safety:**
   - Architecture, typed-effects map, and Pure Blood website plan: [ARCHITECTURE.md](./ARCHITECTURE.md).

## Phase 0 Go / No-Go Spike Checklist

Executed on `linux-x86_64` with Blood `0.0.26 (#9278c48e)` + `clang 19.1.7` + `lld 19.1.7` (`wasm-ld`):

- [x] Verify `blood --version` and `blood new` / `blood test` / `blood run` / `blood build --release` on Linux x86_64 (`10/10` native tests passed; release spike binary = **5.2 MB**).
- [x] **Storage spike (`bsqlite 0.1.0`):**
  - Opened an unmodified copied legacy `v11` `musememory` `memory.db` (**15.4 MB**, `memory_vec` `vec0` intact): `user_version=11`, `tables=23`, **`memories=3927`**, `fact_provenance=0` in **14 ms**.
  - 4-process concurrent WAL stress test (`4 × 250` inserts, `busy_timeout = 10000ms`): **`wal_total=1000`**, zero lost writes, zero hangs.
  - NULL & bad-arity `exec_params` (`T-501`) fail safely without panicking.
  - **Known `bsqlite` DDL limit (non-blocker for one-way import):** `memories_fts` in legacy `v11` uses `id UNINDEXED`, which `bsqlite 0.1.0` does not support (`err(not found)` / `Error.Unsupported`). `trigram` tokenizer is also unsupported. The Blood-native schema creates `memories_fts(title, content, tags, content='memories', content_rowid='rowid', tokenize='porter unicode61')` without `UNINDEXED`, joining `memories` by `rowid`.
- [x] **POSIX ACL spike (action required in Phase 1):**
  - `std.sys.Fs.make_dir_all` preserves `mask::rwx` and `user:openbot:rwx`.
  - **Finding:** `std.sys.write_text` creates files with mode `0600` (`mask::---`, `#effective:---`) and `bsqlite.Database.open_rw` creates `memory.db` with mode `0644` (`mask::r--`, `#effective:r--`).
  - Phase 1 `storage` / `security` **must** pre-create files with `0o666` (or ACL-safe `open`) before `write_text` / `bsqlite.Database.open_rw`, matching the TS PR #661 pattern.
- [x] **Crypto boundary spike (`std.crypto`):**
  - SHA-256 matches Node/OpenSSL vectors byte-for-byte (`""`, `"abc"`, `"musememory"`).
  - Ed25519 keygen/sign/verify + tamper rejection pass.
  - AES-256-GCM seal/open + AAD tamper rejection pass.
  - **Caveat:** Blood `0.0.26` explicitly marks `std.crypto` and TLS **unaudited** — keep the `memory doctor` warning until audited or swapped for an audited backend.
- [x] **MCP stdio spike (`mcp 0.1.0`):** `mcp.Session` handshake (`initialize` → `notifications/initialized` → `tools/list` returning all **12** lean tools → `tools/call` for `memory_context(action="session")`) and `mcp.LineFramer` (CRLF, blank skipping, oversized-line resync) pass natively.
- [x] **Website SSG & Wasm spike:** `html.strict` renders escaped `/musememory/docs` SSG markup natively. Standalone `wasm32-unknown-unknown --release --opt z --emit cdylib` playground probe (`@export` secret-prefix check + match score) builds to **2,843 B raw / 1,606 B gzipped**.
- [x] **Upgrade spike (real `v11` copy):** `muse.storage.migrate_v11_store` ran on a copied **15.4 MB `v11` `.memory/` store** inside a POSIX ACL directory (`u:openbot:rwx,u:harsh:rwx,m::rwx`): `status=PASS source_v=11 target_v=1001 memories=3927->3927 originals=1->1 missing_hashes=0 extra_hashes=0 fts_indexed=3927 backup_files=4`. Output DB shrunk **15.4 MB → 11.1 MB** (−27.8%), and `getfacl` confirmed **`mask::rw-` / `user:openbot:rwx #effective:rw-`** on both `memory.blood.db` and `MANIFEST.sha256`. *(Full binary-swap + `MUSE_UPGRADE_REEXEC=1` E2E moves to Phase 3/5.)*

## Roadmap After Phase 0

| Phase | Scope | Exit Gate |
| :--- | :--- | :--- |
| **Phase 0** | Toolchain setup + spikes above (`blood/spike/`) | **DONE — GO** |
| **Phase 1** | `muse.core`, `muse.security` (Vibeguard 8 rules + fencing + ACLs + crypto), `muse.storage` (`bsqlite` + MessagePack + backup + one-way `v11` importer) | **DONE** (`11/11` native tests + real 3,927-memory migration PASS + ACL `mask::rw-` verified) |
| **Phase 2** | `muse.retrieval` (`caps: []`: sanitize, 256-dim trigram + `i8` cosine KNN, T-616 abstention, T-617 normalized scorer, RRF), `muse.cognition` (`caps: []`: 7-state lifecycle, bi-temporal check, contradiction detector), `muse.context` (`caps: [.Fs]`: T-612 budgets, `CURRENT.md` parser/renderer, ACL-safe atomic save) | **DONE** (`21/21` workspace native tests pass; `muse.retrieval` & `muse.cognition` verified zero-cap) |
| **Phase 3** | `muse.mcp` (12 lean tools, `7/11/12` profiles, `full|compact|lazy`, annotations, `describe`, HTTP origin/host/bearer guards, stdio loop + real DB/Vibeguard/lifecycle handlers), `muse.cli` (`doctor` w/ ACL + `--json`, `upgrade` w/ `--dry-run`, `--rollback`, `MUSE_UPGRADE_REEXEC=1`, `connect` for 52 agents) | **DONE** (`29/29` workspace tests pass; release binary `5.6 MB`, cold start `2 ms`, live stdio E2E + damaged-ACL `doctor` exit `1` verified; Studio HTTP `server` deferred to Phase 3b/4) |
| **Phase 3b** | `muse.server` (embedded Pure Blood Studio HTTP/SSE API + Streamable HTTP `/mcp` route, `Content-Length` TCP framing, constant-time bearer auth, Origin deny-by-default, loopback default bind) + all specialized MCP handlers + MessagePack export wiring + lint cleanup | **DONE** (`30/30` tests pass, `0` lint warnings; release binary `5.9 MB`; live TCP E2E verified all 7 routes incl. `403` origin guard, `201` propose, `200` search, `200` msgpack export, `200` SSE, `12`-tool `POST /mcp`) |
| **Phase 4** | `muse.site` (Pure Blood SSG replacing Astro across all 7 routes + `styles.css` + `llms.txt`/`llms-full.txt` + `blood/wasm/` playground) + **upgraded Pure Blood Studio Dashboard UI** (`muse-design` + `muse-webdev`: shared tokens, BEM, 7 UI states, anti-FOUC, zero-CLS fallback, SSE status, capture drawer, CSP) | **DONE** (`34/34` tests pass; `6.1 MB` binary; SSG builds 10 files / 57.9 KB in **`4 ms`**; Wasm **`2,934 B` raw / `1,646 B` gz**, `0` lint; live TCP `GET /` & `/studio.css` verified; visual browser QA `NOT RUN`) |
| **Phase 5** | **Option A** dependency-free packaging: `blood/install.sh` (SHA-256 fail-closed + optional Cosign), tag-gated `.github/workflows/blood-release.yml` (`v5.*` major release only — no npm launcher), full copied 15 MB `v11` → Blood `upgrade` + ACL + live MCP + `rollback` E2E | **COMPLETE** (E2E verified `3927->3927`, `search` `9` hits, `mask::rw-`, rollback clean; **`0` lint warnings**; held for future `v5.*` major release after remaining polish/browser QA) |

## Installing Blood (Requires Manual Approval)

Because installing Blood pipes a remote script (`curl -fsSL https://blood-lang.org/install.sh | sh`) and writes under `~/.blood`, it must be approved before execution:

```bash
# Inspect first if desired, then install to ~/.blood:
curl -fsSL https://blood-lang.org/install.sh | sh
export PATH="$HOME/.blood/bin:$PATH"
blood --version
```

*Rollback:* `rm -rf ~/.blood` and remove the `PATH` export.

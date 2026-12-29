# Storage Engine Research: Replacing Plain Markdown & Classic SQLite

> **Date:** 2026-12-29
> **Goal:** Recommend the fastest, cleanest, zero-daemon, local-first storage architecture for the forward-only Blood port of `musememory` — replacing eager per-entry YAML/Markdown mirrors and classic single-writer SQLite — without sacrificing ACID safety, POSIX ACL compatibility, multi-agent concurrency, or human inspectability on demand.

---

## 1. Why Replace Today's Plain MD/YAML + Classic SQLite?

Today (`v3.7.1`), `musememory` writes **every entry twice**:
1. Classic SQLite (`memory.db`, WAL + FTS5 + optional `sqlite-vec` C extension) — serialized single writer, text-based SQL parsing on every call, external C extension for vectors.
2. Eager per-entry `.memory/memories/*.yaml` files + plain Markdown (`CURRENT.md`, `USER.md`, `CORE.md`) — high inode/fsync overhead, slow bulk scans/backups, repeated parse/serialize CPU on every read, fragile line-based merging under concurrent agents.

Dropping backward compatibility lets us separate:
- **Hot machine state** (binary, zero-copy/columnar/MVCC, microsecond reads, native hybrid BM25 + vector + graph), from
- **Human/Git view** (generated **on demand** via `memory export --md` / `--okf`, never eagerly mirrored on every write!).

---

## 2. Candidate Evaluation Matrix (Late 2026 Ecosystem)

| Engine / Tech | Category | Strengths | Trade-offs / Risks | Fit for Blood Port |
| :--- | :--- | :--- | :--- | :---: |
| **Turso** ([`tursodatabase/turso`](https://github.com/tursodatabase/turso), Rust rewrite formerly *Limbo*) | SQLite-compatible async MVCC + native FTS + native vectors | `BEGIN CONCURRENT` MVCC (no single-writer stalls!), native `USING fts` powered by **Tantivy** (BM25 + tokenizers + highlighting), native vector types (`vector32`/`vector64`/`vector8`/`vector1bit`/`vector32_sparse`), SQLite dialect/file compatibility | Native ANN vector index still maturing on roadmap; requires C ABI FFI from Blood (or Rust shim) | **★★★★★ TOP PICK (All-in-One SQL)** |
| **Blood `bsqlite`** (built-in pure-Blood SQLite) | Pure-Blood SQLite | Zero FFI, `@derive(sql.Row)`, native Blood safety | Pre-alpha (`v0.0.25`): active WAL concurrency bugs reported on WSL x64; FTS5/BM25/`setAuthorizer`/vector parity unverified | **★★★☆☆ Fallback / Phase 0 test** |
| **LanceDB** ([lancedb.com](https://lancedb.com/)) | Embedded columnar vector + hybrid search (Arrow/Lance) | Best-in-class larger-than-RAM multimodal vectors (IVF-PQ/IVF-HNSW), built-in hybrid FTS + vector `RRFReranker`, zero-copy Arrow | Directory of Lance fragments (not a single file), heavier binary size, weak OLTP mutation/transaction model for `audit.jsonl`/locks/cases | **★★★★☆ Best for >100k vectors** |
| **redb** / **libmdbx** | Transactional embedded KV (CoW B-tree, mmap) | Microsecond zero-copy reads, rock-solid ACID crash recovery, lock-free concurrent readers, tiny footprint | No built-in SQL, FTS, or vector search — you must build secondary indexes (or pair with Tantivy + USearch) | **★★★★★ Best KV/State layer** |
| **Fjall** | Embedded Rust LSM-tree KV | Fast write-heavy ingestion (good for append-only observations, traces, context meter logs) | No SQL/FTS/vector built in; LSM compaction overhead vs CoW B-tree for read-heavy hot paths | **★★★☆☆ Good for event logs** |
| **Tantivy** | Embedded Rust full-text search (Lucene-like) | Sub-millisecond BM25, rich analyzers/ngrams, unbeatable local lexical search | Lexical-only primary DNA (vectors secondary); multi-file segment directory | **★★★★★ Best lexical engine** |
| **USearch** | Embedded SIMD vector library (C++/Rust/C) | Faster & leaner than HNSWlib/FAISS; quantized (`i8`/`f16`/`b1`) HNSW with `mmap` index loading | Pure vector math only — no metadata filtering, no FTS, no transactions | **★★★★★ Best pure ANN engine** |
| **DuckDB** (+ `vss`, `fts`) | Embedded OLAP SQL | Fast analytics, single `.duckdb` file, SQL joins over HNSW + BM25 | OLAP-tuned (heavier cold start & binary size than Turso/redb); single-writer; manual RRF SQL composition | **★★★☆☆ Overkill for hot MCP** |
| **Kùzu / LadybugDB** | Embedded Cypher graph DB | Fast multi-hop GraphRAG traversals in-process | Extra binary weight + C++ toolchain; `musememory`'s graph queries (causal trace, anchors, links) are small 1–3 hop walks easily indexed in KV/SQL adjacency tables | **★★★☆☆ Optional later** |
| **rkyv** / **FlatBuffers** / **Cap'n Proto** | Zero-copy binary serialization | `mmap` directly into typed structs with **zero parse & zero heap allocation**; `rkyv` has `bytecheck` validation | `rkyv` is Rust-native (use via Rust FFI/storage core); FlatBuffers/Cap'n Proto require `.fbs`/`.capnp` schema codegen (polyglot-friendly for Blood) | **★★★★★ Replace YAML/JSON hot files** |
| **Loro** (CRDT) | Local-first CRDT sync & conflict-free state | Conflict-free multi-agent merging for `CURRENT.md` constraints, workstreams, and P2P sync without fragile lock-and-union hacks | Binary op-log needs human-readable renderer for `memory current get` / exports | **★★★★☆ Replace `CURRENT.md` & sync** |

---

## 3. Recommended Architecture (Two Strong Options)

### Option A (Pragmatic Speed Winner — Recommended): **Turso (embedded Rust/C ABI) + Zero-Copy Snapshots + Loro CRDT**
- **Primary DB:** **Turso** single-file store (`memory.tdb` / SQLite-compatible) giving us:
  - **Concurrent writes** via MVCC (`BEGIN CONCURRENT`) — fixes multi-agent lock contention permanently.
  - **Sub-ms BM25 FTS** via built-in **Tantivy** (`USING fts`) — strictly better than SQLite FTS5.
  - **Native vector columns** (`vector8` / `vector1bit` / `vector32`) — eliminates the external `sqlite-vec` C extension!
- **Hot State & Caches (replacing `CURRENT.md`, `USER.md`, `CORE.md`, `observations.jsonl`, `rerun-index.json`):**
  - **Loro CRDT** doc for collaborative project state (`CURRENT.md` constraints, handoffs, active workstreams, and peer sync) — mathematically conflict-free multi-agent merges with zero lock-and-union races!
  - **FlatBuffers / Cap'n Proto** (or `rkyv` behind the Rust FFI crate) for `mmap`'d hot retrieval bundles, prompt templates, and compiled wiki/entity snapshots — **zero YAML parsing on cold start**.
- **Human & Git View (On-Demand, NOT Eager):**
  - `memory export --md` / `memory export --okf` / `memory current get` render clean Markdown/YAML anytime a human or Git diff needs to read it.
  - Zero double-writes on the hot path!

### Option B (Ultra-Minimal / Max Raw Speed): **Composed Embedded Stack (`redb`/`libmdbx` + `Tantivy` + `USearch` + `Loro`)**
- **`libmdbx` or `redb`:** microsecond zero-copy `mmap` KV store for entries (encoded as FlatBuffers/`rkyv`), metadata indexes, adjacency lists (1–3 hop graph), provenance, and hash-chained audit log.
- **`Tantivy`:** dedicated BM25 inverted index with custom code-aware tokenizers (camelCase / snake_case / paths).
- **`USearch`:** `mmap`-loaded quantized (`i8`/`b1`) HNSW vector index (optional; loads lazily only on semantic search).
- **`Loro`:** conflict-free `CURRENT` / multi-agent sync state.
- **Why consider Option B?** Absolute peak latency (tens of microseconds hot read, zero SQL planner overhead, zero SQLite lock heritage).
- **Trade-off vs Option A:** Multi-file store directory instead of one `.db` file, and you own cross-index consistency (write-ahead log + crash replay across KV + Tantivy + USearch).

---

## 4. What Replaces Each Current Plain-Text File?

| Current File | Hot Replacement (Fast Path) | Human/Git Access |
| :--- | :--- | :--- |
| `memory.db` (SQLite v11 + `sqlite-vec`) | **Turso** (MVCC + Tantivy FTS + native vectors) *or* **`redb`/`libmdbx` + `Tantivy` + `USearch`** | `memory query` / `memory export --json` |
| `memories/*.yaml` (eager mirror) | **Removed from hot path** (stored in DB / zero-copy FlatBuffers or `rkyv` records) | `memory export --okf` / `--md` on demand |
| `CURRENT.md` | **Loro CRDT** constraint/handoff log (conflict-free concurrent agent writes) | `memory current get` renders Markdown |
| `USER.md` / `CORE.md` | **KV record** with SHA-256 compare-and-swap (zero whole-file race) | `memory user get` / `memory core get` |
| `audit.jsonl` | **Append-only CRC/hash-chained binary log** (or Turso table with `seq` PK) | `memory audit` (JSON/table) |
| `observations.jsonl` / `context-meter.jsonl` | **Append-only ring / LSM (`Fjall` or Turso WAL table)** | `memory gain` / `memory loops` |
| `originals/` (blobs) | **Content-addressed compressed blobs (`zstd` + SHA-256-16)** | `memory more <handle>` |

---

## 5. Why This Fits Blood Particularly Well

1. **Wait for `bsqlite`? No.** Option A (`Turso`) or Option B (`redb` + `Tantivy` + `USearch`) can live behind a **single thin Rust C-ABI crate** (expanding the `crates/muse-core` pattern we already have and already compile on `cargo`!), while Blood owns the **type-safe, effect-enforced MCP server, CLI, security gates, retrieval scorer, cognition, and HTTP API**.
2. **Even better:** keeping the storage engine in a small Rust C-ABI crate sidesteps Blood's current pre-alpha `bsqlite` WAL gaps, gives audited Rust crypto (Ed25519 / ChaCha20-Poly1305 / SHA-256), **and** unlocks **Turso, Tantivy, USearch, redb, rkyv, and Loro** immediately!
3. **One-command zero-loss upgrade:** the old TS `memory.db` (SQLite v11) + `memories/*.yaml` + `*.md` are read once during `memory upgrade` and imported straight into the new store with an immutable backup kept alongside it (see [UPGRADE-CONTRACT.md](./UPGRADE-CONTRACT.md)).

## 6. Locked Decision: **Track 3 — Pure Blood**

**Selected:** **Track 3 (Pure Blood)** — zero Rust/C FFI target:
- **Primary storage:** Blood's built-in **`bsqlite`** (tested first in Phase 0 for WAL concurrency, `busy_timeout`, `PRAGMA user_version`, and FTS5 parity), replacing eager per-entry `.memory/memories/*.yaml` mirrors with compact built-in **MessagePack / Protobuf** records and on-demand `memory export --md` / `--okf`.
- **Search & vectors:** Native Blood inverted BM25 index (if `bsqlite` lacks FTS5) + native Blood cosine/quantized KNN (replacing `sqlite-vec` and `crates/muse-core`).
- **Blobs & logs:** Content-addressed compressed blobs (`originals/`), append-only hash-chained audit log, and lock-safe binary state replacing fragile Markdown merges.
- **Website:** Pure Blood SSG (`blood/packages/site`) replacing Astro (34 files / 4,984 LOC) + optional Blood Wasm playground.
- **Explicit fallback trigger:** If Phase 0 discovers a hard `bsqlite` data-safety or concurrency blocker (e.g., WSL/Linux WAL corruption under multi-agent load), we report exact evidence immediately before introducing any alternate backend or FFI.

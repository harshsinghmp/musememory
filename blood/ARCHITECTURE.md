# Blood Port Architecture (`workspace.blood`)

> **Target surface:** The lean **12-tool** read/write-separated MCP contract landed on `dev` (`371dd31`) — zero legacy 130-tool baggage.

---

## 1. Planned Workspace Layout

```text
blood/
├── workspace.blood              # Created in Phase 0 once Blood compiler is installed
├── packages/
│   ├── core/                    # Domain types, refinement bounds, v1 storage schema, legacy v11 reader structs
│   ├── security/                # Vibeguard 8 secret rules, prompt fencing, POSIX ACL inspection (no chmod), Crypto boundary
│   ├── storage/                 # Storage trait + chosen backend (Turso / redb+Tantivy+USearch / bsqlite) + Loro CRDT state + zstd blobs + upgrade importer
│   ├── retrieval/               # Additive & normalized scorers, explain breakdown, abstention, focus/shared-budget, RRF fusion
│   ├── cognition/               # 7-state lifecycle, conflicts, contradiction flags, distillation, playbooks, cases, knowledge packs, OKF v0.2
│   ├── mcp/                     # JSON-RPC 2.0 stdio + Streamable HTTP, 12 lean tools, annotations, resources, prompts
│   ├── cli/                     # CLI surface, `upgrade` (binary swap + zero-loss migration + re-exec), `doctor`, `connect` (52 agents)
│   └── server/                  # Embedded Studio HTTP/SSE API (41 /api/* routes)
└── README.md / UPGRADE-CONTRACT.md / STORAGE-RESEARCH.md / ARCHITECTURE.md
```

---

## 2. Typed Effects (Compile-Time Safety Guarantees)

Every MCP tool's safety class becomes a **compiler-enforced effect signature** instead of a runtime annotation promise:

| Effect | Controls | Guarantee |
| :--- | :--- | :--- |
| `FsRead` / `FsWrite` | Store paths, code anchors, exports | The 7 `RO` tools literally cannot declare `FsWrite` |
| `DbRead` / `DbWrite` | Storage engine reads vs mutations | `memory_context(action="query")` & all 7 `RO` tools are statically read-only |
| `Clock` | Expiry, recency decay, `--as-of`, rerun TTL | Deterministic replay tests without global clock patching |
| `Process` | `getfacl`/`setfacl`, `git`, template-gated `verify` | No accidental shell execution inside retrieval/read handlers |
| `Network` | Opt-in LLM adapter, upgrade binary fetch | Zero-network default for all 12 MCP tools (`openWorldHint: false`) |
| `Crypto` | SHA-256, Ed25519 attestation, enclave AEAD | Swappable audited implementation behind one interface |

---

## 3. Lean 12-Tool Surface (Carried Straight from `dev`)

| Class | Profile(s) | Tools |
| :--- | :--- | :--- |
| **RO (7)** | `readonly`, `core`, `full` | `memory_context`, `memory_code_read`, `memory_knowledge_read`, `memory_state_read`, `memory_provenance_read`, `memory_verify`, `memory_sync_read` |
| **W (4)** | `core`, `full` | `memory_capture`, `memory_lifecycle_write`, `memory_state_write`, `memory_ops_write` |
| **DEST (1)** | `full` | `memory_destructive` |

- `openWorldHint: false` on all 12 tools.
- Description modes preserved: `MUSE_TOOL_DESCRIPTIONS=full|compact|lazy`.
- Per-action input & output schemas served on demand via `memory_verify(action="describe", tool="<tool>", sub_action="<action>")`.
- The 9 reviewed read actions keep returning validated `structuredContent` alongside text output.

---

## 4. Storage FFI Seam (If Track 1 or Track 2 Is Selected)

To avoid coupling Blood's business logic to any single storage crate while Blood itself is pre-alpha:

```text
Blood (packages/storage) ──[narrow C ABI]──▶ Rust storage crate (crates/muse-storage)
                                               ├── Track 1: Turso (MVCC + Tantivy FTS + native vectors) + Loro
                                               └── Track 2: redb/libmdbx + Tantivy + USearch + rkyv + Loro
                                               └── Audited crypto (ring / rustcrypto) + zstd blobs
```

Note: `crates/muse-core` already exists in this repo and `cargo`/`rustc` are already installed on the host. Expanding or adding a sibling crate keeps the C ABI surface tiny (~15 functions: `open`, `close`, `put`, `get`, `delete`, `query_fts`, `query_vec`, `crdt_merge`, `audit_append`, `import_sqlite_v11`, `blob_put`, `blob_get`, `sign`/`verify`, `encrypt`/`decrypt`).

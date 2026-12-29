# Blood Port Architecture (`workspace.blood`)

> **Locked decision:** **Pure Blood (Track 3)** — zero Rust/C FFI in the target workspace (`packages/site` replaces Astro for the website too).

> **Target surface:** The lean **12-tool** read/write-separated MCP contract landed on `dev` (`371dd31`) — zero legacy 130-tool baggage.

---

## 1. Planned Workspace Layout

```text
blood/
├── workspace.blood              # Created in Phase 0 once Blood compiler is installed
├── packages/
│   ├── core/                    # Domain types, refinement bounds, v1 storage schema, legacy v11 reader structs
│   ├── security/                # Vibeguard 8 secret rules, prompt fencing, POSIX ACL inspection (no chmod), Crypto effect
│   ├── storage/                 # Pure-Blood bsqlite + binary hot records (msgpack/protobuf) + lock/WAL + zstd/gzip blobs + upgrade importer
│   ├── retrieval/               # Additive & normalized scorers, explain breakdown, abstention, focus/shared-budget, BM25 + SIMD cosine
│   ├── cognition/               # 7-state lifecycle, conflicts, contradiction flags, distillation, playbooks, cases, knowledge packs, OKF v0.2
│   ├── mcp/                     # JSON-RPC 2.0 stdio + Streamable HTTP, 12 lean tools, annotations, resources, prompts
│   ├── cli/                     # CLI surface, `upgrade` (binary swap + zero-loss migration + re-exec), `doctor`, `connect` (52 agents)
│   ├── server/                  # Embedded Studio HTTP/SSE API (/api/* routes) + Streamable HTTP /mcp + upgraded Pure Blood Studio UI (muse-design + muse-webdev)
│   └── site/                    # Pure-Blood SSG replacing Astro (7 routes, SVG diagrams, llms.txt/llms-full.txt, optional Wasm playground)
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

## 4. Website Migration Plan (`apps/website/` Astro → `blood/packages/site`)

Current `apps/website/src` is small and clean: **34 files / 4,984 LOC** — zero dynamic backend, pure static output deployed to GitHub Pages under the `/musememory` base path:

| Current Astro Surface | Count / Size | Pure Blood Replacement |
| :--- | :--- | :--- |
| Routes (`index`, `docs`, `compare`, `benchmarks`, `agents`, `playground`, `404`) | 7 `.astro` files | Typed Blood HTML template functions emitting static `dist/*.html` with `/musememory` base-path helper |
| Layout & chrome (`Base`, `Nav`, `Footer`, `Logo`, `Icon`) | 5 `.astro` files | Shared Blood layout & SVG component functions |
| Figures (`ArchitectureDiagram`, `LatencyChart`, `LifecycleDiagram`) | 3 `.astro` files | Pure Blood SVG builders driven directly by `claims.json` |
| Styles & static brand assets (`public/`, `styles/`, `showreel/`) | CSS/PNG/SVG | Copied verbatim into `dist/` (no Sass/Tailwind/Node build needed!) |
| `llms.txt` / `llms-full.txt` | Generated at build | Emitted in the same `blood run -- site build` pass |
| Interactive `playground` | Client JS today | Optional **Blood → WebAssembly (`.wasm`)** module running real Vibeguard + retrieval right in the browser! |
| Claim integrity (`test/marketing_claims.test.ts`) | Reads `claims.json` | Keep `claims.json` single source of truth; update test once Astro is retired |

**Honest trade-offs of dropping Astro:**
- **Wins:** single language & toolchain across engine + CLI + website, zero `node_modules` for GitHub Pages builds, sub-second SSG builds, real Blood Wasm playground powered by the actual engine code!
- **Costs:** we lose Astro's built-in HMR/image pipeline/ecosystem plugins, so CSS/JS bundling and a11y checks stay lightweight plain CSS + existing Playwright QA gate (`site:qa`) if kept.

---

## 5. Pure-Blood Risk Mitigations (Replacing Rust/C FFI)

Because Track 3 commits to **Pure Blood** (no Rust/C FFI target):
1. **`bsqlite` WAL & FTS5 verification:** Phase 0 tests opening a real `v11` `memory.db`, concurrent readers/writers, FTS5 BM25 (or Blood-native inverted index if `bsqlite` lacks FTS5), and `PRAGMA user_version`.
2. **Hot binary formats without `rkyv`:** Use Blood's built-in **Protobuf / MessagePack** modules (plus `std` compression) instead of eager per-entry YAML mirrors, keeping `memory export --md` / `--okf` for human/Git views.
3. **Pure-Blood inverted index + SIMD cosine KNN:** Avoids external `sqlite-vec` C extension and replaces `crates/muse-core`.
4. **Crypto caveat (explicit):** Blood `v0.0.25` notes its crypto/TLS stack is **unaudited**. Gate encrypted enclave vaults & Ed25519 attestation explicitly behind the `Crypto` effect with a warning in `doctor` until Blood's crypto is audited (or allow an opt-in future audited backend behind that single trait).

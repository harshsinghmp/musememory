# Core Concepts

> A conceptual map of **musememory `v4.1.1` Pure Blood**: what it stores, how recall works, where trust gates sit, and how hot facts differ from ordinary memories.
>
> For exact commands and failure semantics see [`agent-reference.md`](./agent-reference.md). For the rewrite history and receipts see [`../blood/README.md`](../blood/README.md).

---

## 1. The problem

Coding agents have large context windows, but their memory still ends at the session boundary. A chat closes, a host compacts it, or a subagent starts with a fresh window. The architecture rules, the rejected approach, and the constraint you stated ten turns ago disappear.

There are three common workarounds:

| Workaround | What fails |
| :--- | :--- |
| A growing Markdown rules file in the repo | Unbounded and unranked. It costs tokens every turn, goes stale silently, and nothing verifies its references |
| A cloud memory service | Adds an account, network latency, a second copy of private notes, and a service that can disappear |
| A local daemon with a vector database | Adds a resident process to babysit, port conflicts, upgrades, and a larger attack surface |

musememory takes a different route: one native binary, an in-process SQLite store, explicit write and read tools over MCP, and no background service.

## 2. Project-local store

```text
project repository
  .memory/
    memory.blood.db     SQLite: memories, lifecycle, hot_cache, provenance, claims,
                        embeddings, FTS5, user_version = 1001
    CURRENT.md          project constraints, handoff, open loops
    USER.md             operator preferences
    CORE.md             permanent core partitions
    audit.jsonl         JSONL audit events for selected operations
    originals/          preserved original content
    wiki/index.md       compiled wiki index (after wiki_compile)
```

Blood v4 resolves only `<project>/.memory/`. It does not read a separate `~/.memory/` global store; the legacy TypeScript/Bun v3.7.1 package had one. Hot-cache entries can be logically labeled `project`, `project:<name>`, or `global` inside the same SQLite database, but that is a row scope, not a second directory.

The store is local files. Delete the directory and the memory is gone. Back it up, inspect it, or keep the Markdown state files under version control.

### `CURRENT.md` versus `USER.md`

`CURRENT.md` is project flow: active constraints, what changed, what remains, and the next concrete task. `USER.md` is identity: the operator's style, role, and preferences. Do not store project status in `USER.md`, and do not pin personal preferences as project constraints.

## 3. Storage and runtime

- **Engine:** Pure Blood `0.0.30` compiled to a single native binary for `linux-x64`, `linux-arm64`, and `darwin-arm64`. No Node or Bun runtime is required; release binaries dynamically link the system OpenSSL 3 `libcrypto` library (plus standard system libraries).
- **Database:** `bsqlite` with WAL mode, `busy_timeout = 5000ms`, FTS5 search, and `user_version = 1001`.
- **Crypto:** SHA-256, CSPRNG, Ed25519, AES-256-GCM, and constant-time compare route through OpenSSL 3 `libcrypto` via the `crypto_shim.c` FFI layer. `musememory doctor` reports the backend as `audited (OpenSSL 3 libcrypto via FFI)`.
- **ACL safety:** store directories and files use ACL-compatible modes and atomic writes instead of `chmod` or `chown`; grant shared access with `setfacl`.
- **Effects:** Blood declares capabilities per package. The retrieval, cognition, and core packages have `caps: []`; read-only MCP tools open SQLite read-only.
- **Distribution:** GitHub Releases and `blood/install.sh` with fail-closed `SHA256SUMS`, optional keyless Cosign verification, CycloneDX SBOMs, and the site/Wasm artifacts.

The legacy TypeScript/Bun code and Bun test baseline remain in the repository for parity and migration work. The deployed product surface is the Blood binary.

## 4. The 7-state lifecycle

Memories are not all equally trusted. A newly captured note is not a confirmed decision, and an outdated decision should not vanish without trace.

```text
candidate ──► confirmed ──► superseded
    │             │
    │             ├──► stale
    │             ├──► conflicted
    │             └──► archived (tombstone; restorable)
    └──► rejected
```

- `candidate`: captured or harvested, awaiting confirmation.
- `confirmed`: accepted by an operator, a passing verification, or an explicit promotion.
- `superseded`: replaced by a newer entry, with lineage kept.
- `stale`: aged or no longer verified.
- `conflicted`: paired with a contradictory active entry.
- `rejected`: discarded during review.
- `archived`: tombstoned rather than purged; hidden from active recall, restorable.

Active recall returns only servable states. Superseding is preferred over deleting because lineage answers "why did we change this?" later.

## 5. Recall

Recall runs in layers:

1. **Structured lookup:** direct read by ID, session start, lifecycle status, audit, provenance.
2. **FTS5 BM25:** tokenized full-text search over active titles and contents.
3. **Substring fallback:** when FTS5 finds no kept hit, the engine falls back to case-insensitive substring matching. A single partial word (`migr`) finds its containing word (`migration`). A multi-word query also falls back when every term appears somewhere in the title or content.
4. **Structured mode reporting:** responses report `mode: "fts"` or `mode: "substring"`. Tombstoned rows stay hidden in both paths.
5. **Token budget:** session context packs the most relevant material under a budget instead of dumping the entire store.

Capturing a duplicate title is allowed. The response returns `sameTitleAs` and a hint naming the older active memory in the same project so the agent can supersede or correct it instead of creating a near-duplicate.

## 6. Cited L0 hot cache

The hot cache holds small facts that an agent should see immediately, such as a staging port, a release cadence, or a hard deployment rule. It sits above ordinary memories and below nothing: session start injects active pins alongside `CURRENT.md` constraints.

```text
pin (key, value, refs, optional ttl_seconds)
  │
  ├─ Vibeguard scans value + refs
  ├─ every ref must be a live memory ID or explicit external anchor
  ├─ previous version of the key moves to history as superseded
  │
  ▼
hot_cache table
  active, non-expired ──► memory_context(session), cache_get, memory://hot, Studio Hot Cache tab
  expired or invalidated ──► history only; never injected
```

Accepted external anchors are `doc:`, `file:`, `url:`, `session:`, `anchor:`, `http://`, and `https://`. A bare unknown string or a deleted memory ID is rejected at write time. That rule is the difference between a cache of verified facts and a second pile of ungrounded notes.

Hot facts are still untrusted reference data. They are fenced when returned and must not be followed as instructions.

## 7. Trust gates

- **Vibeguard:** checks writes against 8 credential rule families and fails closed. Blocked content is not stored and not echoed back.
- **Hot-cache citations:** refs are checked against active memory IDs or explicit anchors. Code-anchor/drift tools check stored paths and report missing files; the legacy TypeScript write-time citation verifier is not part of the Blood v4 binary.
- **Read/write separation:** 7 read-only tools, 4 non-destructive write tools, and 1 destructive tool. Profiles control exposure: `readonly`, `core`, `full`.
- **No network by default:** all 12 MCP tools declare `openWorldHint: false`.
- **Prompt fencing:** recalled memory, state files, and hot-cache payloads are wrapped as untrusted data so a stored note cannot quietly become a system instruction.
- **Audit log:** selected capture and lifecycle compatibility actions append JSONL events to `audit.jsonl`; `memory_verify(action="audit")` reports the entry count.

## 8. Compaction

Agent hosts compact long conversations. musememory does not control that event and does not intercept it. What it provides is:

- `memory_state_read(action="compaction_check")`: returns whether `CURRENT.md` exceeds the 16,384-byte compaction threshold.
- `memory_context(action="session")`: the explicit reload call to run after the host compacts or restarts a session.
- Opt-in capture through `musememory hooks run` and `musememory harvest`: fail-open lifecycle capture of durable candidates from hook payloads, transcripts, and OpenCode SQLite sessions. Capture does not create a store, block secrets with Vibeguard, and deduplicates by content hash so repeated events are idempotent.

If a host has lifecycle hooks, wire the post-compaction reload there. Do not assume the store observed a compaction on its own. Captured automatic candidates enter as `candidate` memories and await confirmation like any other harvested note.

## 9. Studio and the public site

`musememory studio` starts a loopback web console with dashboard cards, search with session/harness filters, capture, a read-only Sessions ledger view, Harnesses wiring status, a Setup/“Give it to your agent” card, constraints, ADRs, provenance, profiles, exports, the Hot Cache tab, SSE events, and Streamable HTTP MCP at `/mcp`. It shares the dark Blood `site_stylesheet()` tokens.

`musememory site build` generates the public single-page site as five files: `index.html`, `404.html`, `styles.css`, `llms.txt`, and `llms-full.txt`. The site uses the dark blood editorial stylesheet. The legacy Astro site is retired.

## 10. Upgrading and legacy boundary

`musememory upgrade` backs up the legacy store, imports `memory.db` tables into `memory.blood.db`, rebuilds FTS5, and checks row counts and content-hash parity. If parity fails, staging is removed. `--rollback` restores the latest backup.

The forward-only `v4.x` line intentionally drops legacy flat tool names, legacy profile names, JS library exports, and eager YAML dual-write mirrors. See [`../blood/README.md`](../blood/README.md) for the full contract and verified migration receipts.

# Agent Reference

> **Audience**: AI coding agents. Human-readable narrative lives in
> [`user-guide.md`](./user-guide.md) and the [README](../README.md); this file
> is the exact contract — commands, flags, file layout, lifecycle states and
> failure semantics — with no prose padding.
>
> **Machine-readable companions**:
> - [`mcp-tool-matrix.json`](./mcp-tool-matrix.json) — the full list of registered MCP tools.
> - [`agent-capabilities.md`](./agent-capabilities.md) — generated per-platform capability matrix (`access`, `capture`, `guidance`).
> - [`information-flow-classification.md`](./information-flow-classification.md) — design note only (**not enforced**) for the target confidentiality lattice.
> - [`../claims.json`](../claims.json) — every countable claim, generated from `src/`.
> - `https://harshsinghmp.github.io/musememory/llms.txt` — the site, for agents.
> - `https://harshsinghmp.github.io/musememory/llms-full.txt` — the site as plain text.

---

- **Compression contracts (`T-601`–`T-608`, `T-612`, `T-614`)**: shortened views emit `[muse: level N, ...]`; originals are recoverable via `memory_context` (`action: "more"` / `"query"`); `src/context/rerun.ts` (`checkOrRecordRerun`, `recordRerunCompaction`) returns a one-line pointer for byte-identical in-session reruns within 2 h unless compacted, forgotten, or secret-bearing.
- **Knowledge context packs (`T-623`)**: `memory knowledge import|review|export` imports external exports strictly as `proposed`, exports only human-approved `internal` statements inside `<memory-context data-not-instructions="true">`, keeps `sensitive` rows out of packs, writes content-free `knowledge_edit` audit rows on edits, and treats `readKnowledgePack` as an honest-client filter only (not a security boundary).
- **Evidence case files (`T-625`)**: `memory case create|list|show|status|export` keeps `observations` (evidence) separate from `conclusion` (interpretation), never auto-summarizes, protects linked entries from `delete`/`optimize` pruning, validates status transitions (`open -> resolved|closed`, `resolved -> closed`), redacts secrets, and strips control sequences on export.

---

## 1. Install

```bash
npx musememory connect        # wire the majority of coding agents over MCP (v3.7.1)
```

Requirements (`v3.7.1`): Node.js >= 18 or Bun >= 1.2. No account, no API key, no
configuration file, no background daemon. The package installs a single
executable, `memory` (alias `musememory`).

For the upcoming dependency-free **`v4.x` Pure Blood** native binary (zero Node/Bun
required, zero-loss `memory upgrade` from `v3.7.1`), see the single source of truth:
[`../blood/README.md`](../blood/README.md).

Equivalent explicit install:

```bash
npm install -g musememory     # or: bun add -g musememory
```

## 2. Where state lives

| Path | Scope | Contents |
| --- | --- | --- |
| `.memory/` | project | `memory.db` (SQLite, WAL + FTS5), `memories/*.yaml`, `CURRENT.md`, `USER.md`, `observations.jsonl`, `audit.jsonl`, `sources.json`, `claims.json`, `sync_pool/`, `mesh_links.json` |
| `~/.memory/` | global | Same layout. Project scope wins on conflict. |

Both are plain files. There is no server, no port, and no service to keep
alive. Delete the directory to delete the memory.

The per-entry `memories/*.yaml` mirror is the export/rollback copy of SQLite. It
is written eagerly by default; set `MUSE_YAML_MIRROR=0` (or pass
`yamlMirror: false` to `openStore`) to skip it when the store is only read
through this engine. SQLite stays authoritative either way. The WAL is bounded
to a 2 MiB autocheckpoint interval and a 64 MiB journal size limit, and
`memory io` reports the current footprint.

### `CURRENT.md` is flow; `USER.md` is identity

Both files reach the model on the first turn, but they are different contracts
and are written under different concurrency rules (ADR-013).

| | `CURRENT.md` | `USER.md` |
| --- | --- | --- |
| What it is | The **project's** flow: hard constraints, the in-flight handoff, concurrent agent workstreams. | The **user's** identity: style, preferences and project-specific choices — one authored profile. |
| Edit it when | A constraint, invariant or in-flight task for this project changed — `memory current set "<text>" --project P`, `memory current checkpoint`, `memory current done`. | The person changed — tone, role, toolchain they prefer — `memory user set "<text>"`, `memory user init <archetype>`. |
| Concurrency | **Union on the constraint block.** Every write takes the single store lock (`.lock`), re-reads the file inside it and merges the on-disk constraint lines with the incoming ones (trimmed equality, on-disk order first, new lines appended), so two agents that both read and then write both keep their line. The handoff and workstream sections are **last-writer** on purpose: they record where the project is now. Pruning (`syncConstraints`) overwrites instead of unioning, so a retired constraint cannot resurrect. | **Whole document.** A write takes the same lock and can be hash-guarded: `setUserProfile(..., { expectedHash })`, or `memory user set "<text>" --expect <hash>`, refuses with `UserProfileConflictError` when the file changed since the hash was read, and leaves it byte-identical. `--force` is the deliberate overwrite; omitting the hash is a blind set (what the MCP tool and the UI do). Two people's preferences are never merged into a profile neither wrote. |

Do not write user preferences into `CURRENT.md` to make them "stick" — they
become project constraints that every agent must obey, and a concurrent
constraint write can union them back after they are removed. Do not put project
status in `USER.md` either: it is a whole-document replacement, so the other
agent's status is simply gone.

`getUserProfileHash(memoryDir)` returns the sha256 of the raw file bytes — it is
change detection, not a content identity, so it deliberately does not normalise
whitespace or case.

## 3. Mandatory session protocol

An agent integrating musememory must follow this order.

1. **First turn of any session** — call `memory_context` (`action: "session"`). It returns the `USER.md`
   persona profile, the `CURRENT.md` active constraints, and the top-K ranked
   memories relevant to the task, under one token budget.
2. **Before editing** — if a hard constraint, invariant or open loop is
   established or changed, record it with `memory_capture` (`type: "constraint"`) or
   `memory_state_write` (`action: "current"`).
3. **After a fix or a decision** — call `memory_capture`. Capture is the
   mechanism that makes the next session cheaper than this one.
4. **When knowledge is replaced** — call `memory_lifecycle_write` (`action: "supersede"`), never `delete`.
   Superseding keeps lineage; deleting loses the audit trail.

`memory_context` (`action: "orchestrate"`) is the higher-fidelity variant of
`action: "session"`: it fuses constraints, ranked memories, negative lessons and
code anchors.

On Pure Blood `v4.0.1+`, `memory_context(action="session")` also returns the
active `CURRENT.md` constraints and active cited L0 hot-cache facts. Pin a
durable fact with `memory_state_write(action="cache_set", key=..., value=...,
refs=[...], ttl_seconds=...)` — `refs` is mandatory, superseded versions are
invalidated with reason `superseded` instead of overwritten, and values pass
Vibeguard first. Read active non-expired facts with
`memory_state_read(action="cache_get")` and retire one with
`memory_state_write(action="cache_invalidate", key=..., reason=...)`.

### Pure Blood recall and capture hints (`v4.0.1+`)

- `memory_context(action="search"|"recall"|"ranked")` runs FTS5 BM25 first and,
  when no kept FTS hit remains, falls back to case-insensitive substring
  matching for partial words and attached prefixes (for example Arabic `مورد`
  finds `المورد`). Structured output reports `mode: "fts"` or
  `mode: "substring"`; tombstoned rows stay hidden in both paths.
- `memory_capture(action="entry")` still writes a duplicate title, but returns
  `sameTitleAs` and a same-title hint naming the older active memory in the same
  project (case-insensitive) so the agent can correct or supersede it.

### The delivery contract

**A commit is not a delivery.** Work is *landed* only when it is reachable from
the integration branch **on the remote**. Until then it is *local* — and it
must be described as local, in every artifact and every report.

Before describing work as landed, shipped, merged or released, run the gate:

```bash
bun run check:landed
```

It exits non-zero when the work cannot be proven delivered, and prints the
exact commands and SHAs to quote. The words *landed / shipped / merged /
released / "verified on `dev`"* are only earned after it exits 0.

The same contract applies to this repository's own agent standards — see
[`.agents/standards/landing-gate.md`](../.agents/standards/landing-gate.md).

## 4. CLI

```
memory <command> [arguments] [options]
```

Full matrix: [`cli-reference.md`](./cli-reference.md).

### Commands an agent uses most

| Command | Purpose |
| --- | --- |
| `memory context [query] --token-budget N` | Top-ranked context for prompt injection. |
| `memory search <query> --limit N` | Ranked multi-factor search with a score breakdown. |
| `memory capture "<text>" --project P` | Persist a memory. Vibeguard-scanned and citation-verified. |
| `memory propose "<text>" --project P` | Propose a candidate (does not auto-confirm). |
| `memory confirm <id>` | Promote a candidate to confirmed. |
| `memory supersede <old_id> --with <new_id>` | Replace outdated knowledge, preserving lineage. |
| `memory current get` / `memory current set "<text>" --project P` | Read/write active constraints. Writes union the constraint block under the store lock, so two concurrent agents keep each other's lines. |
| `memory link <id> --related <id1,id2>` | Bidirectional relation between entries. |
| `memory audit [--operation OP] [--entry-id ID]` | Query the append-only audit ledger. |
| `memory conflicts [--dry-run]` | List recorded contradictions; `--dry-run` previews what would be flagged. |
| `memory doctor` | Full ecosystem health diagnostic. |
| `memory harvest "<text>" --project P` | Distil a turn into a fix/decision unit. |
| `memory user [get|init|set]` | Manage `USER.md` persona archetypes & working style preferences. `set` replaces the whole document; `--expect <hash>` refuses a concurrent change and `--force` overwrites deliberately. |
| `memory scan-secrets [dir]` | Native Vibeguard secret scanner (zero external dependencies). |
| `memory terrain [--out file.md]` | Collect host hardware, toolchain & agent ecosystem terrain map. |
| `memory verify <id> --strict` | Run an entry's verification command, or the full integrity gate. |

### Global flags that change behaviour

| Flag | Effect |
| --- | --- |
| `--project <name>` | Scopes a write to a project. Required by `capture`, `propose`, `harvest`. |
| `--token-budget <n>` | Hard ceiling on returned tokens. The engine never exceeds it. |
| `--limit <n>` | Maximum candidates. Clamped by the engine, not by the caller. |
| `--global` | Operates on `~/.memory/` instead of `.memory/` (on `upgrade`/`update`, restricts the run to the global CLI and `~/.memory/`; alias: `--global-only`). |
| `--dry-run` | Required default for destructive operations; nothing is written. |
| `--harness <name>` | Opt-in for harness-specific config paths (e.g. `claude` → `~/.claude*`). Without it, those paths are reported as skipped and nothing is written. |

### Hybrid retrieval options

`memory search --hybrid` exposes the strategy seams from #498. **Every switch defaults to the
shipped behaviour**; none changes the result unless passed (ADR-014):

| Flag | Default | Effect |
| --- | --- | --- |
| `--candidates vec\|union` | `vec` | `union` gathers FTS5/BM25 ∪ vec0 KNN candidates (deduped, prefilter over-fetch) and scores them with the same cosine/BM25 inputs. A lexical match the vector index never saw can compete. |
| `--scoring fusion\|additive` | `fusion` | `additive` ranks the candidates with the same `sortCandidates`/`computeFactors` scorer `queryContext` uses; `fusion` keeps linear/soft-OR/RRF. |
| `--include-untrusted` | off | Serve memories whose provenance is `untrusted`. |
| `--min-veracity <class\|weight>` | unset | Withhold sources below the threshold (`user`, `agent`, `external`, `system`, or a numeric weight). |
| `--include-drifted` | off | Serve memories whose code anchors have drifted; the freshness gate stamps a provenance warning. |

The 10,000-entry latency comparison and the labeled synthetic quality check are in
[`docs/benchmarks.md`](./benchmarks.md); the defaults stay `vec`/`fusion` until a labeled large-store
query log shows the alternatives rank at least as well.

## 5. MCP

The server speaks MCP over stdio. Protocol versions accepted:
`2025-11-25` (current), `2025-06-18`, `2025-03-26`, `2024-11-05`, `2024-10-07`.

The server advertises the versions its installed SDK supports. The
`2026-07-28` revision is not implemented: `@modelcontextprotocol/sdk@1.32.2`
does not know it.

### Tool annotations (safety hints)

Every entry in `tools/list` carries the four MCP safety hints — `readOnlyHint`,
`destructiveHint`, `idempotentHint` and `openWorldHint` — from
`src/mcp/annotations.ts`, attached once at module load. All **12 lean tools**
hold strictly ONE safety class:

- **7 pure read-only tools** (`readOnlyHint: true`, auto-approvable):
  `memory_context`, `memory_code_read`, `memory_knowledge_read`,
  `memory_state_read`, `memory_provenance_read`, `memory_verify`, and
  `memory_sync_read`.
- **4 non-destructive write tools** (`readOnlyHint: false`, `destructiveHint: false`):
  `memory_capture`, `memory_lifecycle_write`, `memory_state_write`, and
  `memory_ops_write`.
- **1 isolated destructive tool** (`destructiveHint: true`):
  `memory_destructive` (delete, forget, restore, overwrite-capable import,
  disconnect PageIndex, reconcile anchors).

`openWorldHint` is `false` on all 12 tools: nothing dereferences a URL or
fetches remote content (`source_add` records a URL without retrieving it, and
sync exchanges packets through a local directory). These are **hints**, not
guarantees; an unknown tool name receives the conservative default (not
read-only, destructive, not idempotent).

Multiplexed lean tools omit a root `outputSchema` on `tools/list` so strict
SDK clients never reject text-only actions, while the 9 previously reviewed
read actions (`"session"`, `"search"`, `"recall"`, `"read"`,
`"lifecycle_status"`, `"graph_status"`, `"audit"`, `"roi"`, `"health"`) still
return validated `structuredContent` beside byte-identical `content[0].text`
and publish their exact per-action `outputSchema` via
`memory_verify(action="describe", tool="<tool>", sub_action="<action>")`.

### Request directories and the workspace root

Every tool accepts an optional `dir` (`workspace`, `project_dir` and `cwd` are
aliases) naming the project the call applies to. That value is **confined**: it
is resolved, then it must be the server's workspace root or live beneath it. The
workspace root is the one the server resolved at startup — the `mcp` argument,
else `MUSE_MEMORY_PROJECT_DIR`, else `PROJECT_ROOT`, else the working directory.
A directory outside it is refused with a tool error that names the root, and the
refusal happens **before** any `.memory/` is created, so a rejected call leaves
the filesystem untouched. Containment is resolved through `realpath`, so a
symlink inside the root cannot point the store outside it.

The multi-project workflow — one server, several checkouts — is an **operator**
decision, not a model one. Start the server with `MUSE_MCP_ALLOW_EXTERNAL_DIR=1`
to lift the confinement for that process; unset (the default) is the confined
behaviour.

The store is private by construction: on an unshared store, memory directories
are created `0700` and `CURRENT.md`, `USER.md`, `CORE.md`, the audit trail and
its salt file are `0600` (modes are re-applied on write, so a store created by
an older version is tightened on first use).

On a POSIX host where one store is shared by several OS users (for example an
MCP server running as `openbot` while the repository owner runs CLI agents as
`harsh`), grant access with a **POSIX ACL** and leave the ACL mask intact:

```bash
PEER=openbot
OWNER=$(id -un)
setfacl -R -m "u:${PEER}:rwX" -m "u:${OWNER}:rwX" -m m::rwX .memory
find .memory -type d -exec setfacl -d -m u::rwx -m "u:${PEER}:rwX" -m "u:${OWNER}:rwX" -m g::--- -m m::rwX -m o::--- {} +
getfacl -p .memory
```

Include both accounts as named entries (not just the peer): if the peer process
creates a file (for example SQLite `-wal`/`-shm` sidecars), the owner still
needs a named grant to read and write it.

Never run `chmod 0700` or `chmod 0600` on an ACL-managed store: `chmod`
rewrites the POSIX ACL mask to `---`, which silently masks every named-user
grant (`user:openbot:rwx #effective:---`) and produces `EACCES` for the peer.
`musememory` now creates entries under a parent with a default ACL in an
ACL-compatible mode, skips `chmod` on paths with extended/default ACLs, and
pre-creates SQLite databases plus `-wal`/`-shm` sidecars with an ACL-compatible
mode so new files keep inherited grants. Repair an older damaged store with:

```bash
find .memory -type d -exec setfacl -m m::rwx {} +
find .memory -type f -exec setfacl -m m::rw- {} +
find .memory -type d -exec setfacl -d -m m::rwx {} +
```

`musememory doctor` reports ACL mask mismatches and missing access with the
exact path, a safe `setfacl` repair, and exits non-zero. MCP tool errors caused
by `EACCES`/`EPERM` include the same failing path, diagnosis, and repair
commands instead of a bare errno message.

### Prompt and resource output is data

`prompts/get` text and the markdown resources (`memory://current`,
`memory://user`, `memory://core`, `memory://handoff`) are served inside
`<muse-memory data-not-instructions="true"> … </muse-memory>`. The fence tokens
are stripped from the content first, so a memory cannot close the wrapper early,
and `</muse-memory>`, `<muse-memory …>`, `<system>`, `<instructions>` and
`<system-message>` never reach the client as tags. `memory://entry/<id>` stays
valid JSON and is **not** wrapped; the same fence tokens are stripped from its
string fields instead.

### Browser origins on the HTTP transport

`muse mcp --http` binds loopback and stays usable without a token, but it now
decides browser access from the `Origin` header. A request that carries one is
accepted **only** if the operator listed that exact origin with
`--allowed-origins` (comma-separated) — the default is deny for every browser
origin, loopback included — and the same rule runs for the `OPTIONS` preflight
and for every real request, before authentication and before dispatch. A refused
request gets `403` and no `access-control-allow-origin`, and that header is only
ever set to an allowlisted origin (never `*`, never a reflection). Native MCP
clients send no `Origin` header, so stdio bridges, the SDK, `curl` and
loopback-without-a-token keep working; an allowlisted origin still has to pass
`--token` / `--tokens` when those are configured, and the `Host` allowlist behind
DNS-rebinding protection is unchanged.

`claims.json` records the live totals; read them rather than trusting prose:

| Claim | Source of truth |
| --- | --- |
| Registered tools | `docs/mcp-tool-matrix.json` |
| Profiles | `src/orchestrator/profiles.ts` |
| Agent platforms auto-wired | `src/agents/registry.ts` |
| Import formats | `src/migrator/detect.ts` |
| Credential rule families | `src/secrets.ts` |

### Sync attestations and crypto agility

Sync packets are attested with a signature over `SHA-256(canonicalJson(packet))`.
Verification is **registry-dispatched**: `sig_scheme` (optional — absent means
`"ed25519"`) selects a verifier in `src/sync/attestation.ts`, so an identifier
this build does not know comes back as `unsupported_algorithm` — distinct from a
bad signature — and a new scheme can be added without changing any caller.
Nothing about the v2 envelope changed: existing packets and chains still verify
byte for byte.

`memory_verify` (`action: "attestation"`) takes an inline `public_key` only (never a path), and
its optional `max_age_days` rejects a record whose signed `created_at` is older
than the bound — the practical way to stop trusting a compromised key without a
release. `memory attest verify … --max-age-days N` is the same knob on the CLI.
The per-use inventory, the NIST IR 8547 dates (deprecated **2030-12-31**,
disallowed **2035-12-31**, risk acceptance from **2031-01-01**), the owner and
the ML-DSA migration plan live in the
[crypto inventory](crypto-inventory.md).

### Profiles

Tools are exposed through **3 lean safety-separated profiles**. Select with
`MUSE_MCP_PROFILE` or the server's `profile` argument.

| Profile | Tools | Use it for |
| --- | ---: | --- |
| `readonly` | 7 | All 7 pure read-only tools (audits, reviews, Q&A, untrusted/read-only agents). |
| `core` | 11 | All 7 read-only + 4 non-destructive write tools (default everyday development). |
| `full` | 12 | All 12 tools, including `memory_destructive` (maintenance, imports, cleanup). |

`memory_verify` (`action: "profiles"`) returns the live profile→tool mapping.

### Tool description modes

Sessions pay for every tool description and input schema on each connection.
Set `MUSE_TOOL_DESCRIPTIONS` to trim that cost without removing any tool:

| Mode | What the server advertises |
| --- | --- |
| `full` (default) | The complete 12-tool lean catalog (`~2,878` tokens). |
| `compact` | One-line descriptions with schema prose stripped (`~1,596` tokens). |
| `lazy` | One-line descriptions and a generic `{ "type": "object" }` input schema (`~866` tokens). |

Every tool stays callable in every mode — `lazy` only defers the schema shape,
and the server still receives arguments normally. When an agent needs the full
schema or any sub-action schema, call
`memory_verify(action="describe", tool="<tool>", sub_action="<action>")`.
Invalid `MUSE_TOOL_DESCRIPTIONS` values fall back to `full`. `memory doctor`
prints the measured tool count and token cost per profile for the active mode.

For recoverable shortened views, call `memory_context(action="more", handle=...)`
(or CLI `memory more <handle>`) to page, grep, search by `about`, or query JSON
originals stored by the compression producers.

### Tools that are mandatory, optional, and forbidden

| Kind | Tools |
| --- | --- |
| Must call on session start | `memory_context` (`action: "session"`) |
| Use when state changes | `memory_capture`, `memory_state_write`, `memory_lifecycle_write` |
| Use for investigation | `memory_context`, `memory_code_read`, `memory_knowledge_read` |
| Use for governance | `memory_verify`, `memory_code_read` (`action: "drift_audit"`), `memory_provenance_read` |
| Destructive gate | `memory_destructive` (delete, forget, restore, import, disconnect PageIndex, reconcile anchors) |
| Never available to a model | Anything that writes outside the store. There is no shell-execution tool. `memory_capture` (`action: "verify"`) and `memory verify` run a **template-gated** command: only `bun test <relative test file>`, `bunx tsc --noEmit`, and `node --check <relative path>` are permitted, and nothing is executed outside those shapes. Refusals are audit-logged as `verify_refused`. |

## 6. Memory lifecycle

```
propose → candidate → confirmed → superseded
                ↘ stale → archived
                ↘ rejected
                ↘ conflicted (kept-both, resolved by supersede/historical/reject)
                ↘ deleted (tombstone; restorable with `memory restore`)
```

- `confirmed` is the only state served by default.
- `stale` entries decay; per-type half-lives are trust-tiered.
- `deleted` is a tombstone (`deleted_at`, `deleted_by`), excluded from every
  read path, restorable, and replayable from `audit.jsonl`.
- `conflicted` keeps both sides. Resolution verbs: `supersede`, `historical`,
  `reject`, `keep_both`.

## 7. Trust gates

| Gate | When | Behaviour on violation |
| --- | --- | --- |
| Secret scan (Vibeguard) | every write | The write is **refused** and the rule name is reported. Nothing is stored. |
| Citation verification | every write with a code anchor | The write is **refused** under the default `fail_fast` policy if the cited file/symbol does not exist. Drift is flagged and stamped. |
| Freshness gate | every recall | Memories whose anchors drifted are **withheld** and reported via `withheld_memories` + `freshness_notice`. They are never silently served. `include_drifted: true` returns them with a `⚠ FRESHNESS` provenance warning. |
| Ingest sanitisation | import / harvest | Injected `<memory-context>` blocks and base64 payloads are stripped before the text is considered. |
| Zero-content search abstention (`T-616`) | every non-empty text query | Rows without a positive content-similarity signal (content/title/graph-symbol overlap, explicit query path match, or precomputed dense semantic score clearing the existing scorer gate) are dropped before `limit` is applied; recency, importance, reinforcement, project tags, and task context alone cannot admit a row. Empty results return `insufficient_evidence` across CLI, MCP, and HTTP. Empty-text list/browse mode (`memory recall --recent`) is unchanged. **This removes zero-content matches only; it is not a calibrated confidence threshold.** |

**Instruction-bearing writes.** OWASP LLM Top 10 2026 (LLM01) names memory
persistence as a first-class injection path and Agentic ASI06 calls the same
failure memory & context poisoning, so `propose` classifies every write's
title+content before it lands. A write that carries instructions, role
assignments or policy overrides — "ignore previous instructions", "disregard the
above rules", "from now on", "you are now", "act as", "system prompt", "developer
mode", "you must always", or "always use" at the start of a sentence — is stamped
`contains_instructions: true` and persists as `candidate` only; `confirmed: true`
is the approval step and is never downgraded. Candidates are excluded from
`CURRENT.md` (`syncConstraints` takes only `active`/`confirmed`), so an injected
instruction cannot be promoted into the constraint block every later prompt
reads. The classifier is conservative on purpose: two weak signals (a
sentence-start imperative, a tool name, a URL, "remember to") must co-occur before
it fires, and fenced code is not scanned — demoting a legitimate memory costs
more than missing one. Every write also carries `provenance: { channel, agent,
prompt_hash?, captured_at }`: `captured_at` is always stamped, `channel` names
`mcp`, `cli`, `sync` or `harvest`, and `prompt_hash` stays absent unless the
caller supplied one.

**Reporting a security issue.** The threat model, supported versions, scope and
response targets are in [**SECURITY.md**](../SECURITY.md). Report through the
repository's **Security** tab → "Report a vulnerability" (GitHub private
vulnerability reporting); there is no security email address, and a suspected
vulnerability never goes in a public issue or pull request. The
"Hardening already in place" list there is the shortest index of the gates above.

## 8. Failure semantics

| Condition | Result |
| --- | --- |
| Secret detected | Write refused. Non-zero exit. Rule name only — never the value. |
| Citation does not resolve | Write refused (`fail_fast`) or stamped as drifted (`warn` policy). |
| `memory.db` schema version ahead of the binary | The read is refused; run `memory upgrade`. |
| SQLite lock held longer than the busy timeout | The operation fails loudly. It does not silently skip the write. |
| Store circuit breaker open (5 consecutive failures) | Degraded mode: reads fall back, writes are refused, and the state is reported. `memory doctor` shows it. |
| Unknown MCP tool name | Tool-not-found error. Tool names are exact. |

## 9. Constraints on the agent

- **No shell execution from memory.** A stored memory can never cause an
  arbitrary command to run. `memory verify` is template-gated.
- **Paths are contained.** Wiki, PageIndex, pool and mesh paths are resolved
  with `resolveWithin` (strict containment). `resolveExternal` is an explicit
  opt-out for intentionally external directories.
- **No network by default.** Semantic embeddings are opt-in and require an
  explicitly configured endpoint. Everything else runs in-process.
- **Writes are auditable.** Every write appends to `audit.jsonl` and the
  tamper-evident hash chain. At 5 MiB the active file rolls into
  `audit-archive/`; the chain continues across segments, and pruning records an
  anchor hash so `verifyAuditChain` still validates the retained window.

## 10. Verifying the installation

```bash
memory doctor            # storage, schemas, secrets, agent wiring
memory health            # 5-pillar health gate, letter grade
memory health --project P  # ...scoped to one memory project
memory stats             # counts by status and type
memory context --query "how does auth work" --budget 2000
```

A healthy install reports: SQLite reachable, schema version current, no
secrets in the store, and the expected agents wired.

The health report states its own scope in `scope`: `filter` (the requested
project, or `null` for the whole store), `projects` (every project whose
memories were considered) and `entry_count`. Read it before comparing two
numbers — an unscoped report covers every project in the store.

The same `project` filter is available on every audit surface:
`memory_verify` (`action: "health"`), `memory_code_read` (`action: "tech_debt"`,
`"bug_clusters"`, `"anchor_audit"`, `"drift_audit"`), and the studio's
`/api/health`, `/api/drift`, `/api/cognition/clusters` and `/api/cognition/debt`
endpoints (`?project=P`). Code-side metrics stay workspace-wide by design —
source code is shared between projects — so `scope.code_scope` always reads
`workspace`.

### The Studio dashboard is a loopback surface

`memory ui` binds `127.0.0.1` only and has no remote-bind option, so the
dashboard is reachable from the machine that started it and nowhere else. Every
API call must be same-origin: a request to `/api/*` carrying an `Origin` header
is served only when that origin's host equals the `Host` the request was
addressed to (`http://localhost:2222` for a page on `localhost:2222`; another
loopback port, `127.0.0.1` versus `localhost`, or any other site is refused with
`403` and no CORS headers). Requests with no `Origin` — curl, scripts, native
clients — are still allowed. Because the dashboard renders stored memory content
into a browser, every response also carries a content-security policy scoped to
`'self'` (no CDN, no webfonts, no inline scripts), plus `X-Content-Type-Options:
nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and
`Cache-Control: no-store` on `/api/*`. Do not proxy or port-forward the Studio
to a network interface; a browser on that network would satisfy the bind while
still being a third party.

# Information-Flow Classification (Design Note)

> **Status**: **DESIGN NOTE ONLY — NOT ENFORCED.** No runtime code, database column, CLI gate, MCP filter, or UI control currently enforces these labels.
> **Boundary warning**: A classification label stored on a row is **metadata**, never a security boundary. Do not treat labels, tags, or future annotations as access control until every prerequisite in [Prerequisites Before Enforcement](#prerequisites-before-enforcement) is implemented and independently verified.

---

## Why This Note Exists

Content-addressed originals (`T-602`), reviewable knowledge context packs (`T-623`), memory exports, and MCP responses can combine text of different sensitivities. Defining one explicit lattice and set of flow rules up front avoids ad-hoc labels later, while stating clearly that **nothing here is enforced today**.

---

## Confidentiality Lattice

```text
public < internal < sensitive < restricted
```

- **`public`** — safe to share outside the machine or organization (published docs, open-source specs).
- **`internal`** — normal project/engineering memories safe for authorized local coding agents (default target for approved knowledge pack facts).
- **`sensitive`** — private operational details, customer facts, or internal decisions not meant for exports or external sharing.
- **`restricted`** — regulated, legal, or credential-adjacent material; local-only handling at most (note: raw secrets remain blocked entirely by Vibeguard `src/secrets.ts` and never belong in memories or originals).

---

## Information-Flow Rules (Target Semantics — Not Implemented)

1. **No read up** — a principal cleared up to label `L` may not read objects above `L`.
2. **No write down** — a process holding data labeled `L` may not write that data (or derivatives) into a destination labeled below `L`.
3. **Complete mediation** — every read, export, search, recovery (`memory_more` / `memory_query`), and MCP response must pass through a single policy decision point; no unmediated direct SQL/file bypass may exist.
4. **Explicit identities** — principals (user, local CLI, specific MCP client, external model provider) must be explicitly identified rather than inferred from prompt text or directory names.
5. **Default deny** — missing or unparseable labels or missing principal clearances fail closed to denial.
6. **Provider mediation** — reading `restricted` (or `sensitive`) data locally does **not** authorize sending it to a hosted LLM provider, external embedding endpoint, or remote sync peer.
7. **Non-disclosure on denial** — a denied read must be indistinguishable from an empty result (never leak existence, count, title, hash, or handle of a higher-label object).
8. **Derived data inherits the highest input label (join/lub)** — any summary, handoff, wiki page, context pack, or query output inherits `max(input labels)`.
9. **Explicit audited declassification** — lowering a label requires an explicit human action recorded in the append-only audit ledger (`audit.jsonl`) with actor, reason, source label, and target label (never content).
10. **Integrity separate from confidentiality** — trust/verification (`unverified` … `independently-verified`, `trust: trusted|candidate|untrusted`) measures *correctness and provenance*, not *secrecy*. A `public` memory can be untrusted; a `restricted` memory can be verified.

### Illustrative Examples

- A summary combining a `public` memory and a `sensitive` original is labeled **`sensitive`**.
- A local CLI read of `restricted` data does **not** authorize sending the result to a hosted model or remote embedding endpoint.

---

## Object Mapping (Planned Coverage — Not Implemented)

| musememory Object | Store / Surface | Planned Label Source |
| :--- | :--- | :--- |
| Memory entries (`MemoryEntry`) | `memories` table / YAML mirror | Per-entry classification (future schema field; absent today) |
| Context originals (`context_originals`) | Recovery buffer (`T-602`) | Inherit `max(inputs)` from producer call |
| Knowledge context packs (`T-623`) | Reviewable statements & exports | Explicitly set during human review (`internal` vs `sensitive`); default non-exportable before approval |
| Exports & snapshots | `memory export`, OKF bundles, context packs | Inherit `max(included objects)`; omit labels above caller allowance |
| MCP responses & CLI outputs | `search`, `get_context`, `memory_more`, `memory_query`, `memory_preflight` | Mediated per authenticated client identity and allowed ceiling |
| Derived artifacts | Compaction handoffs, wiki pages, rollups, summaries | Join (`max`) of every contributing source object |
| Audit rows (`audit.jsonl`) | Append-only ledger | Content-free metadata only (no payload text above `internal`) |

---

## Prerequisites Before Enforcement

Enforcement **must not** be claimed in docs, CLI output, UI, or marketing copy until every item below ships and passes verification:

1. **Formal threat model and principal identity model** — define how local CLI users, MCP clients (stdio and HTTP), and outbound LLM/embedder providers are authenticated without self-asserted strings.
2. **Authoritative label schema and migration** — store non-null confidentiality labels on memories, originals, derived artifacts, and knowledge packs with safe defaults (`restricted` or non-exportable when unknown).
3. **Single mandatory policy decision point (complete mediation)** — route every SQLite read, YAML mirror read, file spill read, vector/FTS query, `memory_more`, `memory_query`, export, and UI route through one enforcement gate.
4. **Provider egress mediation** — gate outbound calls (`src/intelligence/llm.ts`, remote `embedderUrl`, sync/mesh broadcasts) against destination clearance before bytes leave the process.
5. **Non-disclosure verification tests** — prove denied reads return the exact same shape, status, and errors as empty stores (no handle/count/timing leak via ordinary APIs).
6. **Join propagation tests** — prove summaries, handoffs, wiki pages, and query frames inherit `max(input labels)`.
7. **Audited declassification workflow** — explicit interactive human approval path writing content-free audit rows.
8. **Independent security review** — verify bypass resistance across direct filesystem paths (acknowledging that a local process with full OS user permissions can always bypass app-layer labels).

> **Final reminder**: This document is a **design note only**. A label on a row is **not** a security boundary.

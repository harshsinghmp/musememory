# 🎫 Context Economy & Memory Honesty — Follow-on Register

> **Status**: Proposed register, awaiting scope review (nothing implemented).
> **Frozen IDs**: `T-601`–`T-625` (do not reuse retired IDs; the v4 register keeps `T-501`–`T-516`).
> **Gate legend**: `U` = unit tests · `F` = full gate (`bun test --timeout 20000` + `bunx tsc --noEmit` + `bun run build`) · `N` = docs/spec only.
> **Constraints**: 100% local, zero-daemon (ADR-001); never touch `.memory/**`; read-only recovery; originals are a recovery buffer, not a second memory system.
> **Decision legend**: `RECOMMENDED` = do it; `OPTIONAL` = nice to have, defer freely; `YOUR CALL` = needs an architectural decision first.
> **Provenance note**: the research behind this register is recorded only in `.agents/research/2026-12-15-context-compression-adaptation.md`; this register intentionally carries no external attribution.

---

## Register Summary

| ID | Title | Priority | Band | Decision | Status | Gate |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `T-601` | Contract levels on every compressed output | P0 | Recoverable context | RECOMMENDED | OPEN | F |
| `T-602` | Content-addressed originals store | P0 | Recoverable context | RECOMMENDED | OPEN | F |
| `T-603` | Recovery tool `memory_more` | P0 | Recoverable context | RECOMMENDED | OPEN | F |
| `T-604` | Exact query tool `memory_query` | P1 | Recoverable context | RECOMMENDED | OPEN | F |
| `T-605` | Compression contract audit mode | P0 | Recoverable context | RECOMMENDED | OPEN | F |
| `T-606` | Determinism and size invariants | P0 | Recoverable context | RECOMMENDED | OPEN | U |
| `T-607` | Secret-aware storing for originals | P0 | Recoverable context | RECOMMENDED | OPEN | F |
| `T-608` | Recoverable compaction handoff | P0 | Recoverable context | RECOMMENDED | OPEN | F |
| `T-609` | Context savings meter and studio panel | P2 | Recoverable context | OPTIONAL | OPEN | U |
| `T-610` | Focus-aware passage selection | P1 | Selection & budgets | RECOMMENDED | OPEN | F |
| `T-611` | Shared-budget multi-memory selection | P1 | Selection & budgets | RECOMMENDED | OPEN | F |
| `T-612` | Consumer-matched budgets and complete-view-first | P2 | Selection & budgets | RECOMMENDED | OPEN | U |
| `T-613` | Lazy MCP tool descriptions and `memory_describe` | P1 | Selection & budgets | RECOMMENDED | OPEN | F |
| `T-614` | Identical-rerun pointer | P2 | Selection & budgets | OPTIONAL | OPEN | U |
| `T-615` | Explain mode with signal breakdown | P1 | Retrieval honesty | RECOMMENDED | OPEN | F |
| `T-616` | Search abstention | P1 | Retrieval honesty | RECOMMENDED | OPEN | F |
| `T-617` | Applicable-signal normalized scoring | P1 | Retrieval honesty | YOUR CALL | OPEN | F |
| `T-618` | Recency tie-breaker unless time-asked | P2 | Retrieval honesty | RECOMMENDED | OPEN | U |
| `T-619` | Contradiction review flags | P2 | Retrieval honesty | OPTIONAL | OPEN | F |
| `T-620` | Evidence compaction with protections | P1 | Retention & safety | RECOMMENDED | OPEN | F |
| `T-621` | Pre-run command guard | P1 | Retention & safety | RECOMMENDED | OPEN | F |
| `T-622` | Agent capability matrix and doctor | P1 | Retention & safety | RECOMMENDED | OPEN | F |
| `T-623` | Reviewable knowledge context packs | P2 | Retention & safety | OPTIONAL | OPEN | F |
| `T-624` | Information-flow classification note | P2 | Retention & safety | YOUR CALL | OPEN | N |
| `T-625` | Evidence case files | P2 | Retention & safety | OPTIONAL | OPEN | F |

**Suggested first wave (if approved):** `T-601`, `T-602`, `T-603`, `T-605`, `T-606`, `T-607` — the recovery core.
Then `T-608`, `T-610`, `T-611`, `T-613`, `T-621`.

---

# Band 1 · Recoverable context

### `T-601` — Contract levels on every compressed output

- **Priority**: P0 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: a shortened output today gives no way to tell whether anything was removed. Readers guess omitted values instead of asking for them, and no later check can prove what a view promised.
- **Exact scope**:
  - Add `CompressionContract { level: 1 | 2 | 3; declaredFormatting: string[]; omitted: Record<string, number>; recovery?: { handle: string; tool: string } }` in `src/compaction/types.ts`.
  - One note builder shared by `src/compress.ts`, `memory_recall`/`memory_context` output, and the compaction handoff: `[muse: level N, <kind>: <what was kept>; <what was left out> NOT shown, do not guess them: <recovery call>]`.
  - Level 1 = same data, compact form, every value decodable. Level 2 = every distinct kind shown, repeats counted. Level 3 = parts omitted, and a handle is mandatory.
  - Enforce at the call site: a level-3 view without a stored original is an error, never a silent downgrade to level 1/2.
  - When in doubt, declare the lower level.
- **Example**:
  ```
  [muse: level 3, focused: 8 memories, kept 3 of 240 passages; 237 passages NOT shown,
   do not guess them: memory_more(handle='a1b2c3d4e5f60718', about='retry policy')]
  ```
  Today the same output is plain Markdown with no statement about what is missing.
- **Out of scope**: changing which text is selected (that is `T-610`); storing the original (that is `T-602`).
- **Acceptance criteria**: note grammar unit-tested for all three levels; level 3 without a handle throws; every producer in scope emits a note; the note survives a round-trip through MCP and CLI output.
- **Dependencies / risks**: depends on `T-602` for level 3. Keep the note short (≤ 2 lines) or it eats the savings.

---

### `T-602` — Content-addressed originals store

- **Priority**: P0 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: compression is currently one-way. Once text is shortened, the removed text is gone, so an agent that needs a detail must repeat the whole expensive tool call. Because musememory persists across sessions, a durable original would stay recoverable even after the agent's own context is compacted or reset.
- **Exact scope**:
  - New table `context_originals(handle TEXT PRIMARY KEY, content_hash TEXT, bytes INTEGER, created_at TEXT, expires_at TEXT, renewed_at TEXT, project TEXT, source TEXT, shown TEXT, secret INTEGER)` in the store DB, with a file spill under `.memory/originals/<handle>.txt` (`0700`) for blobs above a configurable size.
  - Handle = first 16 hex chars of SHA-256 of the text. Storing the same text twice returns the same handle.
  - Per-entry expiry fixed at write time and **renewed** on reuse; settings `context_originals_retention_days` (1/7/30, default 7) and `context_originals_max_mb` (default 500).
  - Cleanup at most hourly on command invocation (no daemon): delete expired entries; above the size cap delete the entries closest to expiry first, protecting anything stored or renewed in the last hour.
  - `forget` and `forget_one`; a missing handle returns a message that explains the likely cause (retention passed, forgotten, other machine, mistyped) and the alternative (re-run the command).
  - Write only through the existing `Store` facade and `src/storage/` write contract; record put/forget events in `.memory/audit.jsonl`.
- **Example**:
  ```
  memory_more(handle='a1b2c3d4e5f60718', start_line=201)
  → [lines 201-260 of 4210]
  ```
  After retention:
  ```
  nothing is stored under handle "a1b2c3d4e5f60718" on this machine.
  Stored outputs are kept 7 days, then deleted; `memory forget` deletes them early.
  Run the command again to see its output.
  ```
- **Out of scope**: ranking over originals (they are addressed by handle only); encrypting the store beyond existing file permissions.
- **Acceptance criteria**: same text → same handle; expiry renewed on reuse; quota eviction removes nearest-expiry first and keeps recent entries; `forget` removes original + shown view + expiry; a copied real store still resolves handles; no writes outside the configured store root.
- **Dependencies / risks**: schema addition and migration; size cap must bound disk use on long-lived machines. Never store inside `.memory/memories/**`.

---

### `T-603` — Recovery tool `memory_more`

- **Priority**: P0 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: level-3 compression is only safe when the omitted parts can be fetched back. This is the other half of `T-601`.
- **Exact scope**:
  - MCP tool and CLI command `memory_more(handle, start_line?, max_lines?, grep?, about?, item?, record?, field?, path?)`, annotated `readOnlyHint: true`.
  - Paging: default page bounded for MCP consumers, trailer prints the exact next call (`[… lines a-b of n; next: memory_more(handle='…', start_line=B)]`).
  - `grep`: case-insensitive, numbered lines, 2 lines before / 3 after when ≤ 10 matches; retry with `a|b` alternatives, then every word; otherwise explain what to try next.
  - `about`: re-run relevance over only the paragraphs the view did not show (skip already-shown text).
  - `item N` / `record KEY VALUE` / `field` / `path '$.items[2].tags'` for structured originals, with ambiguity errors that list the choices.
  - A single line longer than a page shows its first page and says how to reach the rest (search, item, record, query) instead of dumping it.
- **Example**:
  ```
  memory_more(handle='a1b2c3d4e5f60718', grep='timeout')
  → 212: request to db-2 timed out after 30s
    213-   caused by: connection refused
    ...
    [2 of 4210 lines match "timeout"; 'N-' lines are the lines around each match]
  ```
- **Out of scope**: SQL queries (`T-604`); editing originals (read-only forever).
- **Acceptance criteria**: every recovery mode returns ≤ its budget; page trailer round-trips; grep fallbacks tested; `about` never returns text already in the view; all tools annotated read-only; no recovery path can mutate the store.
- **Dependencies / risks**: `T-602`; selector reuse from `T-610` for `about`.

---

### `T-604` — Exact query tool `memory_query`

- **Priority**: P1 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: after shortening, the most common follow-up is exact ("how many failed", "what is the timeout value"), and fuzzy retrieval is the wrong tool for exact questions.
- **Exact scope**:
  - Parse an original into frames: typed tables with an address per row (`line N`, JSON path). Accept a frame only if a round-trip check finds its values again in the original.
  - `memory_query(handle, sql?)` runs SQL in an in-memory SQLite database, read-only: only SELECT and table-info statements, 3 s timeout, value cap 10 MB, SQL cap 1 MB, no table build above 16 MB.
  - Forgiving column names: exact → case-insensitive → unique prefix → unique dotted suffix; an ambiguous name lists candidates.
  - Shortcuts: `count <condition>`, `find <column> = <value>`, `grep <text>`; `<column> contains <text>` in any condition.
  - Empty SQL lists tables, columns and example queries. Results keep original order and carry addresses; the note echoes the query as understood.
- **Example**:
  ```
  memory_query(handle='a1b2c3d4e5f60718', sql="SELECT status, COUNT(*) GROUP BY status")
  → status | count
    ok     | 118
    failed | 42
    [query understood as: SELECT status, count(*) FROM runs GROUP BY status]
  ```
- **Out of scope**: writes of any kind; full SQL support beyond the parsed frames.
- **Acceptance criteria**: authorizer rejects `ATTACH`, `PRAGMA writable_schema`, inserts/updates; timeout enforced; round-trip check rejects a frame that does not match the original; ambiguous name error lists candidates; no query can read a file outside the in-memory DB.
- **Dependencies / risks**: frame parser is the largest piece; reuse `src/schema.ts` types where possible.

---

### `T-605` — Compression contract audit mode

- **Priority**: P0 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: a promise about compression is worthless unless it can be checked. This turns the note into a verifiable property and reuses the existing audit ledger.
- **Exact scope**:
  - `memory_audit` gains `mode: "compression"` (or a sibling tool): for each stored original, decode the stored view according to its declared level and verify.
  - Level 1: decoded view equals the original byte for byte, or equals it through the declared formatting transforms (CRLF→LF, padding removal, key order, minified JSON).
  - Level 2: every folded run matches exact source lines and exact counts; a distinct kind must have been shown before it is folded.
  - Level 3: the note describes the omission and its recovery reference resolves to this original's handle.
  - An unsupported or ambiguous representation FAILS with a reason: `view did not decode to original bytes`, `kind or count mismatch`, `missing or incorrect recovery reference`.
  - Aggregate pass/fail into the health gate.
- **Example**:
  ```
  memory audit --compression
  a1b2c3d4e5f60718  level 2  PASS  (118 folded lines, counts exact)
  9f2c7d1e0a4b6c88  level 3  FAIL  missing or incorrect recovery reference
  summary: 1 pass, 1 fail, 0 unverifiable
  ```
- **Out of scope**: re-running the selector; auditing arbitrary agent transcripts that were never stored.
- **Acceptance criteria**: a tampered view fails; a view pointing at another handle fails; every declared level has at least one positive and one negative test; audit output is deterministic.
- **Dependencies / risks**: `T-601`, `T-602`; each supported format needs a decoder, so start with the formats that have one and fail closed for the rest.

---

### `T-606` — Determinism and size invariants

- **Priority**: P0 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `U`
- **Why**: context assembly feeds provider prompt caches and reproducible debugging. A compressor that emits timestamps, counters or varying bytes silently breaks caching and makes "why did the agent see this?" unanswerable.
- **Exact scope**:
  - Invariant tests over random inputs (unicode, JSON, CSV, logs, deeply nested): output is never longer than the input; never empty for non-empty input; same input → same bytes (clock and randomness frozen); no timestamp, random id or counter appears in a view; every failure path returns the input unchanged.
  - Only the newest tool result may be rewritten in a request assembly; everything already in the conversation passes through byte for byte.
  - Handles are content hashes, so repeated output gets the same handle.
- **Example**:
  ```ts
  for (const input of fuzzInputs()) {
    const a = compress(input, opts);
    const b = compress(input, opts);
    expect(a).toEqual(b);                 // same bytes
    expect(tokens(a)).toBeLessThanOrEqual(tokens(input)); // never larger
    expect(a.length > 0 || input.length === 0).toBe(true);
  }
  ```
- **Out of scope**: performance benchmarks.
- **Acceptance criteria**: the suite fails if a view embeds `Date.now()`, a random suffix or an incrementing id; deep nesting does not stack-overflow; 10k random inputs run under the test timeout.
- **Dependencies / risks**: none; do this before `T-610` so selection cannot bake in nondeterminism.

---

### `T-607` — Secret-aware storing for originals

- **Priority**: P0 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: the recovery buffer is a new place for credentials to land. Vibeguard already scans memory writes; it must also guard every original and every stored view.
- **Exact Scope**:
  - Every `originals.put` goes through `src/secrets.ts`. On a hit, use an "unstored" store object so no code path can write.
  - Secret-looking lines stay visible in the view exactly, but the stored copy replaces them with markers (`<<kept-line-N>>`); markers are restored only in the view, never in the store.
  - A multi-line secret (private key) or an output that is mostly secrets passes whole.
  - Re-check the finished view (a view can recombine fragments into a secret). Never store a `shown` view that fails the scan.
  - The note says `no copy kept (this output looks like it holds a secret); fetch the source again` instead of naming a handle.
- **Example**:
  ```
  [muse: level 2, repeats only: every kind of line shown, repeats counted;
   no copy kept (this output looks like it holds a secret); fetch the source again]
  ```
- **Out of scope**: changing Vibeguard's pattern list beyond what the tests need.
- **Acceptance criteria**: a fake key in an original → nothing on disk and no handle in the note; secret lines still visible in the view; the stored copy contains markers not the secret; private-key block passes whole; `forget` removes everything.
- **Dependencies / risks**: `T-602`; test with synthetic secrets only, never real credentials.

---

### `T-608` — Recoverable compaction handoff

- **Priority**: P0 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: today compaction produces a handoff summary and the pre-compaction context is gone. "Checkpoints must never be partial" is enforced by refusing empty fields, not by preserving what was dropped. Making the dropped context recoverable turns compaction from lossy into lossy-but-reversible.
- **Exact scope**:
  - Before a compaction/handoff, store the full pre-compaction context (or the designated oversized tool results) as one or more originals and include their handles in the handoff document under a `## Recoverable context` section.
  - The handoff keeps its current required invariants; the handle section is additive and never the only content.
  - A post-compaction agent can call `memory_more`/`memory_query` on the handles to get exact text back.
  - Respect `T-607`: a secret-bearing payload is not stored; the handoff says so.
- **Example**:
  ```md
  ## Recoverable context
  - Full pre-compaction transcript: memory_more(handle='0f3a9c21b7e4d658')
  - Failing test output (2.1 MB):    memory_query(handle='77bd0e1a9c4f2b30', sql="find test = 'auth_expiry'")
  ```
- **Out of scope**: changing the handoff's summary generation or its LLM adapter.
- **Acceptance criteria**: after a simulated compaction, a detail omitted from the handoff is retrievable by handle; handoff validation still rejects empty required fields; no handle is emitted for an unstored payload; retention applies.
- **Dependencies / risks**: `T-602`, `T-603`; large contexts must respect the size cap.

---

### `T-609` — Context savings meter and studio panel

- **Priority**: P2 · **Decision**: OPTIONAL · **Status**: `OPEN` · **Gate**: `U`
- **Why**: without measurement we cannot prove the loop is used (recovered events) or worth its cost.
- **Exact scope**:
  - Append-only meter records per shortened output: `{t, source, tool, tokens_in, tokens_out, method, handle, recovered}`; `recovered` flips when `memory_more`/`memory_query` reads the handle.
  - `memory gain` shows today / this week / all time (UTC) and an estimated dollar figure at a reference price.
  - Studio panel: original vs read tokens per period and per source, recent entries side by side with their views, and recovery counts.
- **Example**:
  ```
  memory gain
  today     1.2M tokens saved (38 shortened, 4 recovered)
  this week 6.8M tokens saved
  all time  41.3M tokens saved
  ```
- **Out of scope**: billing or per-provider price tables beyond one reference price.
- **Acceptance criteria**: recovered flag set exactly once per recovery; totals recompute from the log; the panel reads the same data as the CLI; no meter record contains prompt or tool-result text.
- **Dependencies / risks**: `T-603`; keep the log bounded.

---

# Band 2 · Selection and budgets

### `T-610` — Focus-aware passage selection

- **Priority**: P1 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: recall today ranks whole memories, but the expensive part is the text inside them. A budget-aware passage selector keeps the paragraphs that answer the request and names what it dropped.
- **Exact scope**:
  - Split entries into paragraphs; oversized paragraphs split at sentence ends into bounded units.
  - Score units against the focus (user request + tool call reason + arguments) with two local signals: BM25 over unit+heading text with a 0.3 neighbor boost, and static text embeddings. Standardize each signal (z-score), then blend `0.7 × cosine + 0.3 × bm25-neighbor`.
  - Budget = `keep` × total tokens (default 0.5). Headings are pinned only when they cost ≤ 50% of the budget; otherwise a kept paragraph pulls in its nearest heading and pays for it.
  - Preserve source order; emit `[… N paragraphs omitted …]` gaps; entries under 4 units pass whole.
  - Expose `keep` on `memory_recall`/`memory_context`; reuse `src/retrieval/` scoring primitives instead of porting a model.
- **Example**:
  ```
  memory_recall("why did auth expire", keep=0.3)
  ```
  keeps the auth-expiry paragraphs plus their section heading; drops unrelated paragraphs with `[… 12 paragraphs omitted …]`.
- **Out of scope**: changing the outer ranking or the embedding provider used for memories.
- **Acceptance criteria**: deterministic for the same input and focus; never exceeds the budget (except a single oversized unit); a relevant paragraph buried in filler is kept; omitted count is exact; no new model download.
- **Dependencies / risks**: `T-601` note; if embeddings are unavailable, fall back to BM25-only with a declared method.

---

### `T-611` — Shared-budget multi-memory selection

- **Priority**: P1 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: a fixed per-memory cap lets one huge memory crowd out five relevant ones. One shared budget across the retrieved set fixes that, and grouping under source keeps provenance readable.
- **Exact scope**:
  - Score all passages of all recalled memories on one scale, then fill one shared token budget with the best.
  - Group output under `[source: memory://entry/<id>]` in the original document order.
  - Deduplicate exact repeated sentences/paragraphs across memories; count them.
  - Cost accounting includes the source label once per memory and an 8-token join marker, so the budget matches the real output.
  - Footer names memories with nothing kept, the repeated count, and a recovery handle.
  - No gain → return unchanged (method says why).
- **Example**:
  ```
  [source: memory://entry/m_100]
  Retry uses exponential backoff…
  [source: memory://entry/m_207]
  The proxy timeout is 30s…
  [… 2 passages left out …]
  [muse: level 3, focused: 8 memories, kept 5 of 31 passages; 2 memories with nothing kept:
   m_301, m_410; 3 passages repeated in another memory shown once; original 9,842 tokens:
   memory_more(handle='…')]
  ```
- **Out of scope**: changing the retrieval ranking itself.
- **Acceptance criteria**: total output ≤ budget; best passage of a low-ranked memory can still be kept; repeated passages appear once with a count; left-out memories listed; no-gain passthrough tested.
- **Dependencies / risks**: `T-610`, `T-601`.

---

### `T-612` — Consumer-matched budgets and complete-view-first

- **Priority**: P2 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `U`
- **Why**: output over the consumer's truncation limit becomes a useless preview, and paying to produce it wastes the savings. A complete view is also more useful than a focused one whenever it fits.
- **Exact scope**:
  - Per-consumer budget table (MCP text, tool result, CLI, file export) derived from each consumer's actual limit.
  - Prefer a complete view (level 1, or level 2 with everything shown) while it fits `full_view_tokens` (default 6,000). Only larger outputs get a level-3 view.
  - Tighten a view in fixed steps when over budget; an output many times the limit jumps to the tightest step at once.
  - If every step is still over, pass the text through with an honest note instead of sending a view that will be truncated.
- **Example**:
  ```
  full_view_tokens = 6000
  5,400-token JSON → complete level-1 table view (kept)
  92,000-token log → level-2 repeats-only view, tightened to the MCP budget
  4 MB blob      → still over after the last step → passthrough + note
  ```
- **Out of scope**: changing the limits of external clients (we only honor them).
- **Acceptance criteria**: no produced view exceeds its consumer budget in tests; complete view chosen whenever it fits; passthrough on impossible cases; budget table covered by a test per consumer.
- **Dependencies / risks**: `T-601`; limits must be configurable because clients change.

---

### `T-613` — Lazy MCP tool descriptions and `memory_describe`

- **Priority**: P1 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: the MCP surface exposes 126 tools, and every session pays their full descriptions and schemas as input tokens. Profiles cut the count; lazy schemas cut the per-tool cost without removing capability.
- **Exact scope**:
  - `MUSE_TOOL_DESCRIPTIONS=full|compact|lazy` (or a setting): `full` = current behavior; `compact` = short description + stripped schema; `lazy` = short description + generic object schema.
  - Add `memory_describe(tool)` returning the full catalog entry (read-only), available in compact/lazy modes.
  - Keep `full` as the default; document `lazy` for large agent sessions.
  - Measure the token cost of the tool list per profile and print it in `memory doctor` or the studio.
- **Example**:
  ```
  MUSE_TOOL_DESCRIPTIONS=lazy memory mcp   # tool list drops from ~Xk to ~Yk tokens
  memory_describe("memory_capture")        # returns the full schema when the agent needs it
  ```
- **Out of scope**: removing tools or changing their behavior.
- **Acceptance criteria**: every tool remains callable in every mode; `memory_describe` returns the same text as `full` mode for every tool; a snapshot test pins the token count per profile; invalid env values fall back to `full`.
- **Dependencies / risks**: none; this is one of the cheapest wins in the register.

---

### `T-614` — Identical-rerun pointer

- **Priority**: P2 · **Decision**: OPTIONAL · **Status**: `OPEN` · **Gate**: `U`
- **Why**: agents re-run the same recall or shell command many times in a session; sending the identical payload again is pure waste.
- **Exact scope**:
  - Keep a per-session index keyed by `(session, normalized command or query)` storing `{handle, timestamp}`.
  - If the same command/query produces byte-identical output within a window (default 2 h) **and no compaction happened since**, return one line naming the earlier run plus its handle instead of the payload.
  - Anything unsure returns the usual output.
  - Outputs that look like secrets are never recorded.
- **Example**:
  ```
  [muse: the same output as this command's run at 14:32 UTC, byte for byte
   (312 lines, 4,180 tokens): that output is in your context from that run;
   full text: memory_more(handle='…')]
  ```
- **Out of scope**: cross-session deduplication (a pointer is only valid while the earlier output is still in context).
- **Acceptance criteria**: a compaction event invalidates the pointer; a different session never matches; a whitespace-only command difference still matches; the earlier output must still exist in the store.
- **Dependencies / risks**: `T-602`; needs a reliable "compaction happened since" signal from the session store.

---

# Band 3 · Retrieval honesty

### `T-615` — Explain mode with signal breakdown

- **Priority**: P1 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: ranking that cannot explain itself cannot be debugged or trusted. Explain output turns every score into evidence with a contribution per signal.
- **Exact scope**:
  - `memory recall|search --explain` and MCP `explain: true` keep the normal ranked lines and add, per hit, every signal's evidence, weight, raw score and numeric contribution.
  - Inapplicable signals are explicitly marked as not applicable (they are not zero-scored evidence).
  - Report whether the display snippet was truncated and whether provenance was available; unknown status is never inferred as a positive match.
  - Deterministic ordering of the breakdown.
- **Example**:
  ```
  1. m_207  score 0.83
     lexical      w=0.40  s=0.91  +0.364  matched: backoff, retry
     recency      w=0.05  s=0.77  +0.039  tie-breaker only (query asks nothing about time)
     importance   w=0.20  s=0.50  +0.100
     graph        n/a (no code anchor)      +0.000  not applicable
  ```
- **Out of scope**: changing weights; that belongs to `T-617`.
- **Acceptance criteria**: the sum of contributions reproduces the reported score within epsilon; every factor in `computeFactors` appears exactly once; `--explain` never changes the ranking; snapshot test for one golden query.
- **Dependencies / risks**: reuse `deriveWhyRetrieved` and receipts rather than a parallel scorer.

---

### `T-616` — Search abstention

- **Priority**: P1 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: returning rows just because they are recent, important or in the project looks like evidence but is not. An empty answer with a reason is more useful than a confident non-match.
- **Exact scope**:
  - For a non-empty text query, a row must have a positive content-similarity signal. Recency, importance, reinforcement, project tags or task context cannot by themselves make it relevant.
  - Filter before applying the result limit.
  - Empty results are explained as "insufficient evidence", on CLI, MCP and HTTP alike.
  - Empty-text browsing (list mode) is unchanged.
  - Document that this removes zero-content matches; it is not a calibrated confidence threshold.
- **Example**:
  ```
  memory search "quantum flux capacitor"
  No matches: there is not enough evidence for this query.
  Try fewer or different words, or list recent entries with `memory recall --recent`.
  ```
  Instead of returning the 5 most recent memories because nothing matched.
- **Out of scope**: a semantic threshold or reranker.
- **Acceptance criteria**: a store with only project-tag overlap returns empty for a content query; a genuine keyword match still returns; the limit does not hide a later match; list mode unaffected; MCP and CLI wordings tested.
- **Dependencies / risks**: must not silence valid fuzzy/semantic hits; test with the existing golden query set.

---

### `T-617` — Applicable-signal normalized scoring

- **Priority**: P1 · **Decision**: YOUR CALL · **Status**: `OPEN` · **Gate**: `F`
- **Why**: additive scoring inflates a candidate when several signals merely exist, even if each is weak, and a missing signal silently changes the scale. A weighted mean over applicable signals keeps scores comparable.
- **Exact scope**:
  - Replace `Σ weight × score` with `Σ(weight × score) / Σ(weight)` over signals that apply, keeping the existing weights as the mixing weights.
  - Inapplicable signals leave the denominator; they are reported as not applicable.
  - Keep `deriveWhyRetrieved` and `--explain` output consistent.
  - This is a scoring change: run the full benchmark gate before and after and attach both numbers.
- **Example**:
  - Additive today: 3 applicable signals at 0.1 each + 1 signal at 0.9 = 1.2 (looks strong).
  - Normalized: `(0.1 + 0.1 + 0.1 + 0.9) / 4 = 0.30` (honest).
  - With one signal missing, the additive total changes scale; the normalized total does not.
- **Out of scope**: rewriting the scoring factors themselves.
- **Acceptance criteria**: no rank regression outside the benchmark's tolerance on the frozen query set; explain sums still reproduce the score; a property test proves the score stays in `[0, 1]`.
- **Dependencies / risks**: decision needed because it can shift established rankings; keep it behind a settings flag for one release if adopted.

---

### `T-618` — Recency tie-breaker unless time-asked

- **Priority**: P2 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `U`
- **Why**: recency should order equally relevant results, not outrank a better match when the user never asked about time.
- **Exact scope**:
  - Detect time questions with a short word list ("recent", "latest", "today", "ago", "last/this/past" + period). Deliberately miss unknown phrasings rather than guess.
  - Give recency full weight only when the query asks about time; otherwise keep 10% of its weight.
  - Explain marks the second case as `tie-breaker only`.
- **Example**:
  ```
  "recent errors"      → recency weight 1.00
  "retry policy"       → recency weight 0.10 (tie-breaker only)
  "what changed last week" → recency weight 1.00
  ```
- **Out of scope**: semantic time parsing.
- **Acceptance criteria**: a test proves a better content match outranks a newer weaker one for a non-time query, and a newer equal match wins; explain labels match; a time query keeps the old behavior.
- **Dependencies / risks**: `T-615` for the label; the word list is intentionally incomplete and documented as such.

---

### `T-619` — Contradiction review flags

- **Priority**: P2 · **Decision**: OPTIONAL · **Status**: `OPEN` · **Gate**: `F`
- **Why**: a fuzzy contradiction should be a reviewable suggestion, not an automatic status change. Overwriting a belief on a lexical heuristic loses evidence.
- **Exact scope**:
  - `contradiction_flags(id_a, id_b, status pending|confirmed|rejected, reviewed_at)` as a separate table.
  - Heuristic: ≥ 2 shared distinct terms plus differing negation cues, order-independent; the result is labelled heuristic, never a truth claim.
  - `memory contradictions <a> <b>` reports both records and records a pending flag; `list`, `confirm`, `reject` set status and reviewed_at.
  - Nothing is overwritten or deleted; the existing `conflicted` status path stays available for confirmed cases.
- **Example**:
  ```
  memory contradictions m_100 m_207
  → flag 7 pending: 2 shared terms (timeout, proxy), negation differs
  memory contradictions confirm 7
  → both memories kept; flag confirmed; conflict recorded
  ```
- **Out of scope**: semantic entailment; auto-confirming a flag.
- **Acceptance criteria**: argument order does not change the result; a flag never mutates memory rows; confirm/reject is idempotent; the heuristic's limits appear in the output.
- **Dependencies / risks**: could duplicate the existing conflict path; adopt only if the review queue is actually wanted.

---

# Band 4 · Retention and agent safety

### `T-620` — Evidence compaction with protections

- **Priority**: P1 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: bulky evidence should shrink without losing the row, the identity or the audit trail. Today the choice is keep everything or delete; there is no middle that preserves searchability.
- **Exact scope**:
  - `memory compact` is a dry run by default; `--apply` is explicit.
  - Protected always: failures, error-fingerprinted runs, bookmarked/pinned memories, entries referenced by a confirmed memory or an open case.
  - Thresholds (tunable): session transcript ≥ 256 KiB and ≥ 180 days old (45 days if an approved lesson references it); successful command output > 64 KiB.
  - Rows are never deleted. IDs, timestamps, commands, statuses, links and provenance remain searchable.
  - Compacted output keeps a head and a tail around `[COMPACTED: … bytes omitted]`; the original byte count is preserved so `audit` and `list` do not underreport.
  - Raw files (session transcripts) are untouched; a session whose backing file is missing is not selected.
  - Lessons and the originals buffer are not compacted by this command.
- **Example**:
  ```
  memory compact
  Would compact 3 items (dry run):
    session s_44    312 KiB → marker (raw file kept, 180+ days)
    run r_118        96 KiB → head+tail with [COMPACTED: 88 KiB omitted]
    run r_201        skipped: failure fingerprint
  Apply with: memory compact --apply
  ```
- **Out of scope**: deleting evidence; TTL expiry policy (`retention.ts` already handles decay).
- **Acceptance criteria**: dry run writes nothing; protected rows are never selected; after apply the row still exists and is searchable, and `audit` reports the same retained byte count; `--apply` is idempotent; linked case runs are skipped.
- **Dependencies / risks**: must be reversible via export/backup guidance; never touch `.memory/**` mirrors directly (go through the store).

---

### `T-621` — Pre-run command guard

- **Priority**: P1 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: a lesson is most valuable *before* the mistake, not after. musememory already stores negative patterns; feeding them back before a command runs closes the loop.
- **Exact scope**:
  - `memory_preflight(command, agent?)` MCP tool and CLI `memory preflight -- <command>`: match the command against confirmed negative memories/lessons (exact text, then normalized whitespace, then tokens).
  - Returns `allow | warn | deny` with the matching memory id, title and reason. Never executes the command.
  - Hook integration: the pre-tool hook can call it; deny only when the memory is confirmed and the user opted in (`hooks.preflight = "off" | "warn" | "deny"`, default `warn`).
  - A lesson is only a guard if it explicitly opts in (for example, a `guard` tag or a structured `when` field); ordinary negative memories only warn.
  - Time-box the check (default 200 ms) and fail open on timeout, with a one-line note.
- **Example**:
  ```
  $ memory preflight -- git push --force origin main
  DENY (m_117 "never force-push shared branches")
  reason: this repository lost commits to a force-push on 2026-04-02
  override: re-run with --force-anyway (recorded in the audit ledger)
  ```
- **Out of scope**: sandboxing or intercepting every shell command globally.
- **Acceptance criteria**: never executes input; a stale/superseded memory does not guard; override is audited; timeout fails open with a note; injection text in a memory cannot change the verdict beyond its stored rule; deny is impossible without an explicit setting.
- **Dependencies / risks**: pre-tool hook coverage differs per agent (see `T-622`); keep it advisory by default.

---

### `T-622` — Agent capability matrix and per-capability doctor

- **Priority**: P1 · **Decision**: RECOMMENDED · **Status**: `OPEN` · **Gate**: `F`
- **Why**: "supports N platforms" is not falsifiable. Access, automatic capture and memory-use guidance are three different capabilities, and each can fail independently.
- **Exact scope**:
  - For every platform in the registry, declare three booleans with evidence: `access` (MCP read/write), `capture` (automatic recording via a verified hook), `guidance` (memory-use instructions installed).
  - Only verified hooks may claim `capture`; everything else is `access` and/or `guidance`.
  - `memory doctor` checks each capability independently and prints a per-platform row with a reason when a check fails.
  - Keep the three columns in the docs generated from the registry so the matrix cannot drift.
- **Example**:
  ```
  platform      access  capture  guidance
  claude-code   ✓       ✓        ✓
  cursor        ✓       ✗        ✓        capture: no verified hook
  codex         ✓       ✓        ✗        guidance: not installed
  ```
- **Out of scope**: adding new platform integrations; this is about honest claims.
- **Acceptance criteria**: every registry entry has all three fields; a doc check fails when the matrix and registry differ; doctor exits non-zero only for installed-and-broken capabilities; no platform is listed as capture without a hook test.
- **Dependencies / risks**: requires auditing existing claims, which may reveal overstatements; that is the point.

---

### `T-623` — Reviewable knowledge context packs

- **Priority**: P2 · **Decision**: OPTIONAL · **Status**: `OPEN` · **Gate**: `F`
- **Why**: imported external context (chat exports, other agents' memories) should be proposed, reviewed and fenced, never silently injected as instructions.
- **Exact scope**:
  - Import produces proposed statements with source platform, ingestion method, source hash and a masked excerpt; idempotent on `(memory_id, source_hash)`.
  - A person approves (`internal`, agent-visible) or keeps (`sensitive`, not exported). No setting auto-approves.
  - An edit bumps a version and writes a content-free audit row.
  - Context-pack export wraps each statement as a labelled fact with source and date inside `<muse-memory data-not-instructions="true">`; a test stores a prompt-injection payload and checks it comes back inert.
  - Access is one function taking client, project and allowed sensitivity; a denied read looks the same as an empty one. Document the limit: a filter for honest clients, not a security boundary.
- **Example**:
  ```
  memory knowledge import ~/exports/chat
  → 14 statements proposed, 3 skipped (duplicate), 1 skipped (still looks like a credential)
  memory knowledge review
  → approve 9 (internal) · keep 2 (sensitive) · reject 3
  memory knowledge export --project musememory > context-pack.md
  ```
- **Out of scope**: syncing with a vendor's built-in memory; public endpoints.
- **Acceptance criteria**: re-import is idempotent; nothing is visible before approval; injection payload inert; sensitive never in a pack; denial indistinguishable from empty; no knowledge content in audit rows.
- **Dependencies / risks**: needs real export fixtures; parsers are unverified without them.

---

### `T-624` — Information-flow classification note

- **Priority**: P2 · **Decision**: YOUR CALL · **Status**: `OPEN` · **Gate**: `N`
- **Why**: context originals and context packs will carry mixed-sensitivity text. A written lattice and rules prevent ad-hoc labels later, and an honest "not enforced" status prevents security theater.
- **Exact scope**:
  - Design note only (no runtime): lattice `public < internal < sensitive < restricted`; no read up, no write down, complete mediation, explicit identities, default deny, provider mediation, non-disclosure on denial, derived data inherits the highest input label, explicit audited declassification, integrity separate from confidentiality.
  - List the prerequisites before enforcement may be claimed, and state everywhere that a label on a row is not a boundary.
  - Map which musememory objects would carry labels (memories, originals, context packs, exports, MCP responses).
- **Example**:
  ```
  A summary combining a `public` memory and a `sensitive` original is labelled `sensitive`.
  A local read of `restricted` data does not authorize sending the result to a hosted model.
  ```
- **Out of scope**: any schema or runtime enforcement; that needs a separate approved decision.
- **Acceptance criteria**: document reviewed by the user; no code or UI claims enforcement; prerequisites numbered; limits repeated in the doc's opening.
- **Dependencies / risks**: easy to mistake for an implemented feature; keep the status line first.

---

### `T-625` — Evidence case files

- **Priority**: P2 · **Decision**: OPTIONAL · **Status**: `OPEN` · **Gate**: `F`
- **Why**: incident reviews and drift audits need a durable record that keeps observations separate from interpretation and never auto-summarizes.
- **Exact scope**:
  - `memory case create --title … --memory-ids … --observations … --conclusion … --unresolved … --status open|resolved|closed`.
  - Observations (evidence) and conclusion (interpretation) are separate fields and render separately; no automatic summary is ever generated.
  - Only explicitly supplied IDs are linked. Linked entries are retained: `delete` refuses them and prune skips them.
  - `list`, `show`, `export` (JSON with redacted evidence; `--format markdown` with fenced code blocks, control sequences stripped).
- **Example**:
  ```sh
  memory case create --title "Auth expiry regression" --memory-ids m_117,m_207 \
    --observations "m_117: token TTL test failed; m_207: clock skew found on CI runner" \
    --conclusion "CI clock skew caused the expiry failure" --unresolved "Why only on CI?" --status resolved
  memory case export 1 --format markdown
  ```
- **Out of scope**: automatic case creation from failures.
- **Acceptance criteria**: observations/conclusion never merged; delete refuses linked entries; export redacts secrets and strips control sequences; status transitions validated.
- **Dependencies / risks**: `T-602` if cases also reference originals; otherwise standalone.

---

## Decisions to settle before implementation

1. Where originals live: main SQLite DB, file spill under `.memory/originals/`, or both (DB index + files).
2. Default retention for originals: 7 days, or tied to the project's memory lifetime.
3. Is `memory_more` in the default MCP profile or only the full profile?
4. Do we adopt `T-617` (normalized scoring) behind a flag, or not at all?
5. Is `T-624` documentation worth writing now, or after the originals store ships?
6. Should the pre-run guard (`T-621`) default to `warn` or `off`?

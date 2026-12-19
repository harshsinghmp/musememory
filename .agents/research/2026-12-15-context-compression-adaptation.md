# Context-Compression Adaptation Brief

> **Date**: 2026-12-15 · **Status**: research complete, no code shipped
> **Sources studied**: <https://github.com/allenjoseph05/pithio> · <https://pithio.dev/> · <https://pithio.dev/docs>
> **Source license**: Apache-2.0 (embedded model MIT). We adapt **mechanisms and ADRs**, not code; any copied
> code would need the Apache-2.0 notice kept.
> **Scope note**: this file is the designated research location for competitor attribution, per the
> Sanitized IP rule. No competitor name, URL or attribution may leave this file into code, comments,
> tickets, commits, PRs or docs.
> **Standing constraints applied**: 100% local, zero-daemon; never touch `.memory/**`; recovery must be
> read-only; originals are retained data, not a second memory system.

---

## 0. The one idea worth adopting first

The source's whole product is a single loop:

```
tool output / document / retrieved chunks
        │
        ▼
┌───────────────────────────┐
│ focus-aware selector      │  question = user request + call reason + arguments
│ (exact rules per format,  │
│  BM25 + static embeddings)│
└───────────┬───────────────┘
            ▼
   shortened view + a NOTE that declares:
     - contract level 1 / 2 / 3
     - what was left out and how much
     - "do not guess; fetch it back"
     - a recovery reference (handle)
            │
            ▼
   content-addressed original kept locally
   (originals/<sha256[0:16]>.txt, TTL + size cap)
            │
            ▼
   read-only recovery: more / grep / q (SQL) / item / record / field / path
```

The short context is what the model reads; the long context is one command away, addressable, and
verified against the view it produced. That is exactly the property the user wants:

> "context is shortened and full context is still available elsewhere."

The rest of this brief breaks that loop into adoptable pieces.

---

## 1. Mechanism catalog (priority-ranked)

Legend: **P0** = the recovery core, do first; **P1** = selection and integration; **P2** = formats,
ops and evidence. Effort: **S** ≤ 1 day, **M** 2–5 days, **L** 1–2 weeks.

### P0-1 · Content-addressed original store with retention and GC

**What the source does**
- Handle = first 16 hex chars of SHA-256 of the original text. Same output seen twice → same handle.
- Originals live in `originals/<handle>.txt`; the shortened view is kept next to it as
  `<handle>.shown.txt` so `show`/`audit` can compare the two.
- Per-entry expiry is written at store time (`<handle>.exp`) and **renewed** when the same output is stored
  again. Changing retention affects new entries only.
- Retention 1/7/30 days, store cap 500 MB; when over, the originals **closest to expiry** are evicted
  first, and anything stored/renewed in the last hour is protected.
- Cleanup runs at most hourly (timestamp file), writes atomically (temp file + rename), directory `0700`.
- `forget` / `forget_one` delete original + view + expiry; a missing handle returns an explanation that
  says why (retention, forget, other machine, typo) and what to do instead (re-run the command).

**Why it matters for musememory**
`memory_compress` today returns a shorter string and nothing else: the removed text is unrecoverable.
A durable handle store turns every compression into a reversible edit, and because musememory persists
across sessions, recovery keeps working **after the agent's own context window has been compacted or
reset** — a stronger property than the source has.

**Adaptation**
- New SQLite table `context_originals(handle TEXT PK, content BLOB, content_hash TEXT, bytes INTEGER,
  created_at, expires_at, renewed_at, project, source, shown TEXT, secret INTEGER)` in the store DB,
  plus an optional file spill for large blobs (`.memory/originals/<handle>.txt`, `0700`).
- Do not invent a second store: go through the existing `Store` facade and `src/storage/` write contract.
- Implement `put`, `renew`, `expires`, `cleanup`, `trim_to_size`, `forget`, `forget_one`, `absent(handle)`.
- Reuse `.memory/audit.jsonl` for put/forget events rather than a new ledger.

**Lands in**: `src/store/` (new `originals.ts`), `src/store.ts`, `src/paths.ts`, settings keys.
**Effort**: M.

### P0-2 · Declared contract levels on every shortened view

**What the source does**
Every view opens with a note naming exactly one level:
1. **Lossless** — same data, written more compactly (tables for JSON lists, columns grouped, search
   grouped by file, padding removed). Every value decodes back; formatting changes are declared.
2. **Repeats only** — every distinct kind of line shown, repeats counted exactly.
3. **Focused** — parts omitted; the note says what, how much, that it is not shown, and "do not guess,
   fetch the one you need".
When in doubt, declare the lower level. Recovery (handle) is mandatory for level 3. Integrations that
cannot offer recovery (plain proxy) may only use levels 1–2.

**Why it matters for musememory**
Small models guess omitted values. Today `memory_compress` silently normalizes whitespace and headers;
the reader cannot tell whether anything was dropped. A level declaration makes the output honest and
makes the compression auditable.

**Adaptation**
- `CompressionContract { level: 1|2|3; declaredFormatting: string[]; omitted: OmissionCounts;
  recovery: { handle?: string; tool?: string } }` in `src/compaction/types.ts`.
- Note builder shared by all producers (`compress.ts`, `memory_recall`, handoff, transcript views):
  `[muse: level N, <kind>: ... ; original X tokens: muse_more(handle='...')]`.
- Enforce: level 3 without a stored handle is an error at the call site, not a silent downgrade.

**Lands in**: `src/compress.ts`, `src/compaction/`, `src/mcp/handlers/insight.ts`.
**Effort**: S–M.

### P0-3 · Read-only recovery surface (`more`, `grep`, `q`)

**What the source does**
- `more HANDLE` pages lines (default 200 lines / 20k chars), with a trailer that prints the exact next call.
- `more --about TEXT` re-runs the relevance selector over the **left-out** paragraphs only, so the agent
  can ask for a topic instead of exact text (skips what the view already showed).
- `more --grep TEXT` shows 2 lines before / 3 after for ≤10 matches; retries with `a|b` alternatives,
  then with every word, then explains what to try next.
- `more --item N`, `more --record KEY VALUE`, `more --field`, `--path '$.items[2].tags'`.
- `q HANDLE "count status = 500"` runs exact queries over the original (see P1-3).
- Recovery commands are read-only and the only ones pre-approved for the agent.
- A single line longer than a page shows its first N chars and says how to reach the rest (search, item,
  record, query) instead of dumping megabytes.

**Why it matters for musememory**
This is the half of the loop that makes shortening safe. Without it, P0-2's level 3 is a lie.

**Adaptation**
- MCP tools, all annotated `readOnlyHint: true` in `src/mcp/annotations.ts`:
  `memory_more(handle, start_line?, max_lines?, grep?, about?, item?, record?, field?, path?)`
  and `memory_query(handle, sql?)` (P1-3).
- Default page budget matched to MCP consumers (P1-6), with `[… lines a–b of n; next: …]` trailer.
- `about` reuses musememory's existing retrieval scoring instead of a new one.
- Every failure message names the cause and the alternative (retention expired → re-run; ambiguous
  record → use grep/item; no such field → list fields).

**Lands in**: `src/mcp/catalog.ts`, `src/mcp/handlers/` (new `recovery.ts`), `src/store/originals.ts`.
**Effort**: M.

### P0-4 · Contract audit: verify the view against its own note

**What the source does**
`audit` re-derives the original from the stored view and checks the promise, not the vibe:
- level 1: decode the view and compare to the original **byte for byte** (or the declared formatting
  transform, e.g. CRLF→LF, padding removal, key order, minified JSON);
- level 2: every folded run must match exact source lines and exact counts; every distinct kind must
  have been shown first;
- level 3: the note must describe the omission and the recovery reference must resolve to **this**
  original's handle;
- an unsupported or ambiguous representation **fails** (`view did not decode to original bytes`,
  `kind or count mismatch`, `missing or incorrect recovery reference`).
It also parses structured lines (search groups, path groups, grouped tables, aligned tables, psql,
CI prefixes, logs) back into canonical form before comparing.

**Why it matters for musememory**
It turns the compression contract into a verifiable property and plugs into the existing audit
ledger/health pillars. A compressor that cannot be audited will drift.

**Adaptation**
- `memory_audit` gains a `mode: "compression"` (or a `memory_audit_compression` tool) that walks
  `context_originals`, decodes each stored `shown` view by level and reports per-entry PASS/FAIL with
  reasons; aggregate into the health gate.
- Keep the "ambiguous representation cannot pass" rule.

**Lands in**: `src/audit.ts`, `src/mcp/handlers/audit.ts`, `src/health/`.
**Effort**: M.

### P0-5 · Determinism and cache-safety invariants

**What the source does**
- Only the newest tool result is changed; system prompt, tool definitions, earlier turns and thinking
  blocks are forwarded **byte for byte**. No headers added upstream.
- Same input → same bytes: no timestamps, counters or random ids inside a view; handles are content
  hashes, so a repeated output gets the same handle.
- Output is **never longer than the input** and never empty for non-empty input.
- Every failure path returns the input unchanged.
- These are enforced by property/fuzz tests (`invariants.rs`) over random unicode, JSON, CSV, logs,
  deeply nested input.

**Why it matters for musememory**
Prompt caching and reproducible retrieval both depend on byte stability; musememory assembles context
from many sources, so a nondeterministic compressor silently destroys provider cache hits and makes
"why did the agent see this?" unreproducible.

**Adaptation**
- Invariant test file `test/compress-invariants.test.ts`: never-larger, never-empty, idempotence where
  declared, same-input-same-bytes (freeze clock/random), no clock in output, deep/odd unicode.
- In `memory_recall`/context assembly: only the newest tool block may be rewritten; everything already
  in the conversation is passed through untouched.
- No counters in notes; counts are content-derived.

**Lands in**: `test/`, `src/compress.ts`, `src/orchestrator/context.ts`.
**Effort**: S.

### P0-6 · Secret-aware storing (safe mode)

**What the source does**
- If output looks like it holds a secret: never store it. Web/JSON results may still be shortened
  **without** a stored copy; the note replaces the handle with "no copy kept (… secret), fetch the source
  again".
- Secret-looking lines are shown **exactly**, the rest is shortened, and the stored copy has those lines
  replaced by `<<kept-line-N>>` markers; the markers are re-expanded in the view but never in the store.
- Multi-line secrets (private keys) or mostly-secret output pass whole.
- In CI logs where secrets are pre-masked as `***`, only the strong rules run.
- After a pre-step (CI prefixes stripped, progress redraws resolved) the inner text is checked again,
  because removing a prefix can reveal a credential line.
- The store is replaced by an `unstored()` stand-in so no code path can accidentally write.

**Why it matters for musememory**
Vibeguard already scans writes, but the *recovery store is a new place to leak*. This is the exact
pattern that keeps recovery safe: shorten what is safe, keep secret lines visible, store nothing.

**Adaptation**
- Route every `originals.put` through `src/secrets.ts`; on a hit use an `unstored` store object.
- Store-side redaction with restore markers, re-check after the view is built (a view can recombine
  fragments into a secret).
- Never persist `shown` views that fail the secret scan (the source does this too).
- Audit `forget` and retention for secret entries.

**Lands in**: `src/secrets.ts`, `src/store/originals.ts`.
**Effort**: S–M.

### P1-7 · Focus-aware hybrid selection for context assembly

**What the source does** (documents/prose path)
- Split into paragraphs; oversized paragraphs split at sentence ends into ≤N-token units.
- Score units against the **focus** (user request + agent's reason for the call + arguments):
  BM25 over unit+heading text, plus a neighbor boost (0.3 × best adjacent score);
  static embeddings (256-dim, mean of word-piece vectors, L2-normalized);
  z-score-standardize both signals and blend `0.7 × cosine + 0.3 × bm25-neighbor`.
- Budget = `keep` × total tokens. Headings are pinned only if they cost ≤ 50% of budget; otherwise a kept
  paragraph pulls in its nearest heading and pays for it.
- Output preserves source order, with `[… N paragraphs omitted …]` gaps.
- Docs with < 4 units pass whole; anything unsure falls back to the outline or full text.

**Why it matters for musememory**
`memory_recall` already fuses ranked memories, but the **selection of passages inside** a memory set is
budget-blind. This gives a principled, local, deterministic selection with a declared keep ratio.

**Adaptation**
- Reuse `src/retrieval/` scoring primitives (RRF, BM25-ish signals, embedders) rather than porting
  the embedding model; the blend/standardization/budget logic is the adoptable part.
- Add `keep` (default 0.5) to `memory_recall` / `memory_context`, parameterized per profile.
- Apply neighbor boost and heading pinning; keep document order in the output.

**Lands in**: `src/retrieval/`, `src/orchestrator/context.ts`.
**Effort**: M.

### P1-8 · Retrieval-set compression (many documents, one question)

**What the source does**
- `compress_documents(docs, question)`: all passages of all docs scored on one scale, best kept until
  one shared budget is used, grouped under `[source: …]` in the documents' own order.
- Exact sentence/paragraph repeats across documents are shown once and counted.
- Cost accounting includes the source label (charged once per doc) and an 8-token join marker, so the
  budget reflects the real output.
- A footer names documents with nothing kept, the repeated-passage count, and a handle for recovery.
- Passes through unchanged when everything was kept or there is no gain.

**Why it matters for musememory**
`memory_recall` returning N memories is exactly "retrieved chunks for one question". A shared budget
prevents one giant memory from crowding out five relevant ones, and source labels keep provenance.

**Adaptation**
- Implement as the context-size governor for `memory_recall`: per-entry source label
  (`memory://entry/<id>`), shared knapsack budget (already partly in `retrieval/tiered.ts`), dedupe of
  overlapping content, left-out list, handle for recovery.
- Keep the "no gain → return unchanged" rule.

**Lands in**: `src/retrieval/tiered.ts`, `src/orchestrator/context.ts`.
**Effort**: M.

### P1-9 · Exact query engine over originals (`q`)

**What the source does**
- Parse the original into **frames**: typed tables with an address per row (`line N`, a JSON path).
- A frame is accepted only if a **round-trip check** finds its values again in the original.
- Query in SQLite in-memory, read-only: an authorizer allows reads and functions only; value size 10 MB,
  SQL 1 MB, 3 s timeout; >16 MB builds no tables.
- Forgiving names: exact → case-insensitive → unique prefix → unique dotted suffix; ambiguous names list
  candidates.
- Shortcuts `count <cond>`, `find col = value`, `grep text`, `search words`; `col contains text` works
  anywhere; results keep original order and carry addresses; the note echoes the query as understood.
- Empty SQL lists tables/columns with example queries.

**Why it matters for musememory**
Exact questions ("how many entries have status failed", "what is the timeout in retry policy") are what
agents ask after a context is shortened. SQL over the original beats another fuzzy retrieval round, and
the read-only authorizer matches our local-first posture.

**Adaptation**
- `memory_query(handle, sql?)` using `bun:sqlite` in-memory DB; authorizer via `db.authorizer` or a
  statement allowlist (SELECT/PRAGMA table_info only); enforce limits and timeouts.
- Frames from JSON/JSONL/CSV/Markdown tables/YAML exports.
- Reuse existing schema.ts types for column naming.

**Lands in**: `src/mcp/handlers/recovery.ts`, `src/util/` (frame parser), `src/cache.ts`.
**Effort**: M–L.

### P1-10 · Lazy / compact tool descriptions for a large MCP surface

**What the source does** (MCP gateway)
`tool_descriptions: full | compact | lazy`:
- `full`: full description + schema;
- `compact`: short description + stripped schema;
- `lazy`: short description + generic object schema, plus a `pithio_describe(tool)` tool that returns the
  full definition on demand.
The gateway also strips/normalizes connector descriptions and forwards only the tool's own arguments,
adding a local `focus` hint.

**Why it matters for musememory**
The MCP server exposes 126 tools. Every session pays their full schemas as input tokens. Profiles reduce
the count, but a lazy-schema mode plus `memory_describe` would cut the per-session cost much further
without losing capability.

**Adaptation**
- Add `MUSE_TOOL_DESCRIPTIONS=full|compact|lazy` (or a setting) to `src/orchestrator/profiles.ts`.
- `memory_describe(tool)` returns the full catalog entry; annotate as read-only.
- Keep `full` as default for discoverability; document lazy for large agents.

**Lands in**: `src/mcp/catalog.ts`, `src/orchestrator/profiles.ts`.
**Effort**: S–M.

### P1-11 · Identical-rerun dedupe

**What the source does**
Same command, byte-identical output, same session, within 2 hours, and **no compaction in the transcript
since** → a one-line note ("the same output as the run at HH:MM, byte for byte, N lines, M tokens: that
output is already in your context") plus the handle. Anything unsure gives the usual view. Outputs that
look like secrets are not recorded.

**Why it matters for musememory**
Agents re-run the same recall/search/test commands constantly; repeating the payload wastes context. The
"has the context been compacted since?" check is the subtle correctness bit: a pointer is only valid if
the earlier output is still in context.

**Adaptation**
- Per-session rerun index keyed by `(session, normalized command/query)` storing `(handle, timestamp)`.
- Before returning a pointer, check whether a compaction/checkpoint happened since (musememory knows its
  own compaction events, so this is easier than parsing a transcript).
- MCP `memory_recall`/`memory_search` repeats benefit; also shell `memory run` if added.

**Lands in**: `src/sessions.ts`, `src/mcp/handlers/retrieval.ts`.
**Effort**: S–M.

### P1-12 · Budgets matched to the consumer's limits, complete view first

**What the source does**
- A complete view (level 1, or level 2 with everything shown) is preferred whenever it fits
  `full_view_tokens` (6,000 default); only larger outputs get a focused level-3 view.
- Hook targets: 25k chars for Bash/PowerShell, 40k for MCP text (the agents' own truncation limits).
  Views over that are tightened in fixed steps; a huge output jumps to the tightest step at once.
- Still over after every step → not sent as a view; the agent's own handling applies.
- Where the reader has no limit (SDK/proxy): a complete JSON view is also allowed at ≤40% of the
  original and ≤40k tokens.

**Why it matters for musememory**
Output that exceeds the MCP client's truncation limit becomes a useless preview. The "don't bother if it
still doesn't fit" rule avoids paying for a view that will be truncated anyway.

**Adaptation**
- Per-consumer budget table (MCP text, tool result, CLI, file export), tighten in fixed steps,
  final fallback = full text with an honest note.
- Prefer complete views when they fit; only then focused selection.

**Lands in**: `src/settings.ts`, `src/mcp/output-schemas.ts`, `src/compaction/`.
**Effort**: S.

### P2-13 · Exact per-format rules

**What the source does**
Dedicated lossless or counted views for: test runs, builds, compiler diagnostics, git log/diff, file
lists, search matches, JSON records, CSV/TSV, YAML/TOML, logs, CI logs, HTML→Markdown, document trees
(Notion/ADF/Slack), tables (aligned/psql/JSON), plus structural "shaping" of connector JSON (drop
empty values, avatar/icon URLs, API self-links, duplicated rich-text copies; flatten person/enum
wrappers; never touch keys, ids, numbers, user-facing links, bodies, dates) with every removal counted
and reported.
Source files being edited and short outputs pass whole; a local file read passes whole because an edit
needs exact text.

**Why it matters for musememory**
The formats musememory actually emits are narrower: transcript JSONL, memory JSON API responses, YAML
mirror files, Markdown wiki pages, Markdown tables, test/build logs, file lists, diffs. Implement only
those, with the same "count and declare removals" discipline.

**Adaptation**
- Shape-detection order (records → single → doctree → html → prose → table → logs → code → binary/empty).
- Per-format modules under `src/compaction/formats/`, each returning `(view, contract, removed)`.
- Never shape a file the agent may edit (source files pass whole).

**Lands in**: `src/compaction/`, `src/transcript.ts`.
**Effort**: L (incremental, one format per ticket).

### P2-14 · Document outline and repeat folding

**What the source does**
- Long doc without focus → outline: every heading; every paragraph by its first sentence (three
  shrinking lead lengths until it fits); line ranges for what is not shown; code blocks collapsed to
  one line + range; tables to 2 rows + row count; list items 3 shown + count; if still too big, headings
  with their section's line ranges. Then "additional complete passages in source order" fills leftover
  budget evenly across the document.
- Repeated paragraphs (≥80 chars) are replaced by `[same paragraph as line N above]` and counted.
- Reference pages (man pages, usage text) get a different budget policy (first 30% sequential).

**Why it matters for musememory**
Wiki pages, ADRs and long memory bodies are documents. An outline that names line ranges is navigable
with the recovery surface from P0-3.

**Adaptation**
- `memory_more`/`memory_recall` outline view for prose above the budget; line numbers must match the
  stored original so `--start LINE` works.
- Fold repeats as level 2 and let the audit verify counts.

**Lands in**: `src/compaction/`, `src/wiki/`.
**Effort**: M.

### P2-15 · Facet summaries over capped sets

**What the source does**
When items are capped, the note reports value counts over **all** items (`status: 12 failed, 88 ok`), so
the model knows the distribution without reading every row. The audit recomputes facets with fewer
entries until it reproduces the declared prefix, proving the counts.

**Why that matters**: a capped list plus true counts is usually enough to answer "are there failures?".

**Adaptation**: `memory_recall`/`memory_query` footers report facets over the full result set (status,
type, project), with exact counts; audit recomputes them.

**Lands in**: `src/retrieval/format.ts`.
**Effort**: S.

### P2-16 · Metering, gain, show, dashboard

**What the source does**
- `savings.jsonl`: one record per shortened output `{t, server, tool, tokens_in, tokens_out, method,
  handle, recovered}`; `recovered` flips when the agent fetches the original back.
- `gain` (today / week / all time, estimated dollars at a reference price), `stats`, `audit`,
  `diagnose`, `show` (side-by-side original vs view), `dashboard` (local web UI with Overview, Activity,
  Usage).
- `diagnose` explains spend from local session records, with `--project`, `--source`, `--json`.

**Why it matters for musememory**
We already have a web observability studio; a context-savings panel with the recovered flag is the
missing feedback loop that proves the mechanism is used and correct.

**Adaptation**: extend `src/ui.ts` + observability with a per-tool/per-project savings meter backed by
`context_originals`; `memory gain` CLI; recovered flag on `memory_more`.

**Lands in**: `src/ui.ts`, `src/observability/`, `src/cli/`.
**Effort**: M.

### P2-17 · Benchmark honesty protocol

**What the source does**
Public datasets, questions **frozen and checksummed before any run**, each run once, the shortened
result compared with the full original **on the same questions in the same run**, 95% ranges, and a
per-question CSV (both scores, tokens, cost) plus a script that checks every chart/table against the
raw results.

**Why it matters**: musememory has a `benchmarks/` folder; this protocol makes accuracy claims
falsifiable instead of anecdotal.

**Adaptation**
- Retrieval-set eval (already on the R17 roadmap): fixed question sets, baseline = full context,
  per-question output, range, reproducible check.
- Report both accuracy and tokens; do not claim a win when the range crosses zero.

**Lands in**: `benchmarks/`, `test/`.
**Effort**: M.

### P2-18 · Invariant fuzz harness and golden fixtures

**What the source does**
Randomized inputs (unicode, JSON, CSV, logs, deep nesting) asserting the global invariants; golden
parity data for the embedding tokenizer; per-format tests including "actual search/CSV/JSON bodies are
decoded"; tests that a tampered view fails the audit.

**Adaptation**: port the shape of the tests, not the fixtures: property tests for never-larger /
never-empty / deterministic / audit-detects-tampering; golden files for the note grammar.

**Lands in**: `test/`.
**Effort**: S–M.

### P2-19 · Proxy/gateway fallback and pre-approved recovery

**What the source does**
For agents whose hooks cannot replace a tool result, a local API proxy rewrites only the newest turn's
tool results (everything else byte for byte to keep prompt caching) for Anthropic Messages, OpenAI Chat
Completions and Responses. Without a shell tool it only writes more compactly and cuts nothing. It also
ships an MCP gateway that proxies many servers, forwards arguments, adds a `focus` hint, and adds the
recovery tool to the tool list.

**Why it matters / caution for musememory**
musememory is already an MCP server, so the gateway is mostly not applicable. The adoptable parts are
(a) "only the newest result changes" for hook integrations, and (b) pre-approving the read-only
recovery commands. A network proxy would add a daemon-shaped component and is **not** worth adapting
under the zero-daemon rule.

**Adaptation**: hook integrations pass the newest tool result through compression + recovery; recovery
tools carry `readOnlyHint: true`; no proxy.

**Lands in**: `src/hook.ts`, `src/hooks/`, `src/mcp/annotations.ts`.
**Effort**: S.

### P2-20 · Store hygiene settings

**What the source does**: `retention_days` 1/7/30, `store_max_mb` (≥10, default 500), per-entry expiry
fixed at write time, renew on reuse, `forget`, hourly cleanup, quota eviction nearest-expiry-first with a
one-hour protection window.

**Adaptation**: settings `context_originals_retention_days`, `context_originals_max_mb`; cleanup hooked
to existing maintenance commands (not a daemon); `memory forget` CLI; never store inside `.memory/`
managed mirrors.

**Lands in**: `src/settings.ts`, `src/store/originals.ts`, `src/cli/`.
**Effort**: S.

---

## 2. What NOT to adapt (scope discipline)

- **Do not build a second memory system.** The originals store is a recovery buffer, not a competing
  cognitive store: no promotion ladder, no lifecycle, no wiki, no retrieval ranking over originals.
  It is addressed by handle only.
- **Do not add a daemon or a network proxy.** Zero-daemon is non-negotiable (ADR-001). Cleanup runs on
  command invocation, like the source's hourly check.
- **Do not vendor the Rust codebase or its dependency stack.** Reimplement the mechanisms in TypeScript
  against existing musememory primitives; if any code is ever copied, keep the Apache-2.0 notice.
- **Do not copy the 20-agent hook matrix.** `connect.ts` already handles 52 platforms.
- **Do not hoard originals forever.** Retention defaults, size cap, `forget`, and secret exclusion are
  part of the mechanism, not an afterthought.
- **Do not compress a file the agent may edit.** Local source reads pass whole; exact text is required
  for an edit.
- **Do not trust a view you cannot audit.** If a format has no decoder, declare the lower level or pass
  through.

---

## 3. Suggested first slice (5 tickets)

1. **Contract core** (`S`): `CompressionContract` types + note builder + level enforcement in
   `src/compress.ts`; unit tests for the note grammar.
2. **Originals store** (`M`): `context_originals` table, content-hash handle, TTL/renew/cleanup/quota,
   `forget`, secret guard, audit events.
3. **Recovery tools** (`M`): `memory_more` (page/grep/about/item/record/field/path) and `memory_query`
   (read-only SQL), annotated read-only, with a page trailer that prints the next exact call.
4. **Contract audit** (`M`): decode-and-verify per level, integrated into `memory_audit` + health.
5. **Wire the loop** (`M`): `memory_recall`/`memory_context` and the compaction handoff return views with
   handles; the pre-compaction context is stored so a compacted agent can recover omitted detail.

Later: lazy tool descriptions (`S`), savings meter (`M`), per-format rules (one ticket per format),
retrieval-set selection, benchmark protocol.

## 4. Success measures

- Share of shortened outputs that carry a valid contract note (target 100%).
- Audit pass rate and count of level-3 views without a resolvable recovery reference (target 0).
- Tokens saved per tool and per project; recovery calls per 100 shortened outputs (proves the loop is
  used, not decorative).
- Retrieval-set accuracy on a frozen eval with full context as the baseline (must not regress outside
  the 95% range).
- Invariant suite green (never larger, never empty, deterministic, audit detects tampering).

## 5. Open questions for the user

1. Should originals live in the main SQLite DB, as files under `.memory/originals/`, or both (DB index +
   file spill)? The source uses plain files with atomic writes.
2. Default retention for recovery originals: 7 days (source default) or tied to project memory lifetime?
3. Should `memory_more` be part of the default MCP profile or only the full profile?
4. Do we want the lazy tool-description mode as a default for large agent sessions?

---

# Part B — Second source: persistent debugging memory (added 2026-12-15)

> **Sources studied**: <https://github.com/wuisabel-gif/MemWhale> (MIT) · README, `docs/architecture.md`,
> `docs/concepts/{capture,memory,retrieval}.md`, `docs/adr/0001-knowledge-memory.md`,
> `docs/information-flow-policy.md`, `docs/reference/{compaction,storage,case-files}.md`,
> `docs/contradiction-flags.md`, `docs/project/SEARCH_ABSTENTION.md`, `docs/limitations.md`, core scorer source.
> **Attribution rule**: this file only. Nothing below names the source outside this document.
> **Ticket register**: [`../context/ticket-plan-context-economy.md`](../context/ticket-plan-context-economy.md).

Where Part A is about *recoverable compression*, Part B is about *memory that stays honest*: evidence
versus conclusions, review gates, compaction that never deletes, retrieval that can say "I have no
evidence", and integrations that state exactly what they can do.

## B1 · Evidence and lessons are different objects

- Captured facts (command, args, cwd, exit status, timestamp, stdout, stderr) and human/agent
  conclusions (lessons, fixes) are stored and displayed as different things with provenance.
- MCP-authored lessons land **unapproved** by default and wait in a review queue; readers only see
  approved + active rows.
- Provenance keeps agent identity separate from source type (`command`, `session`, `note`); a display
  label never pretends a human ran something an agent ran.

**Adapt**: musememory's `source`/`provenance` fields already distinguish channels; add an explicit
`observed | concluded` axis for harvested evidence vs distilled memory, and keep agent-written entries
in `candidate` unless reviewed.

## B2 · Retention, expiry and compaction are three different things

- TTL expiry removes something from normal retrieval but **keeps its row**.
- Compaction shrinks bulky evidence but **never deletes rows**: IDs, timestamps, commands, statuses,
  links and provenance stay searchable.
- Policy: dry run by default; `--apply` is explicit; failures, error-fingerprinted runs and bookmarked
  runs are always protected; large *successful* output is compacted first.
- Compacted output keeps a head and a tail around `[COMPACTED: … bytes omitted]`; `byte_count` still
  reports the raw size so audits do not underreport retained evidence; raw session files are untouched.
- Lessons are never compacted: the lesson is the durable summary that makes the evidence disposable.
- Case-linked command runs are retained; `delete` refuses them and prune skips them.

**Adapt**: musememory's decay/archival is non-destructive already; adopt the explicit three-way model
and the "protected evidence" policy for the originals store from Part A (GC must never evict an original
that a confirmed memory or open case references).

## B3 · Retrieval honesty

### Weighted mean over *applicable* signals
Score = `Σ(weight × strength) / Σ(weight)` over signals that actually apply; an inapplicable signal is
excluded from the denominator (not scored zero), carries a human-readable `detail`, and the blend is
explainable per signal. Contrast: additive scoring silently inflates when a signal is missing.

### Recency as tie-breaker unless the query asks about time
Recency keeps full weight only when the query contains time words ("recent", "latest", "today", "ago",
"last week", "this morning"); otherwise it keeps a tenth of its weight, enough to order equally
relevant results without outranking a better match. Explain output marks the second case as
"tie-breaker only". Detection is a short word list that deliberately misses some phrasings rather than
guess.

### Search abstention
For a non-empty text query a row must have a positive content-similarity signal. Recency, importance,
reinforcement or project tags cannot by themselves make a result relevant. Filtering happens before the
result limit. An empty result is explained as **insufficient evidence**, not dressed up as a match.
Explicitly: this removes zero-content matches; it is not a calibrated confidence threshold.

### Explain mode
`search --explain` (and MCP `explain: true`) keeps the ranked lines and adds every signal's evidence,
weight and numeric contribution; inapplicable signals are labelled, snippet truncation and missing
provenance are reported, and unknown status is never inferred as a positive match.

## B4 · Review gates instead of silent mutation

- Agent-written notes wait in a pending queue; `approve` / `reject` are explicit.
- Contradiction flags are their own records between two memory IDs with `pending | confirmed | rejected`
  and `reviewed_at`; the original evidence is never overwritten. The check is an openly heuristic
  lexical test (≥2 shared distinct terms plus differing negation cues), order-independent.
- Knowledge import proposes statements; a person approves (`internal`, agent-visible) or keeps
  (`sensitive`). An edit bumps a version and writes an audit row; conflicts keep both claims.

**Adapt**: musememory's contradiction engine writes `conflicted` status + mutual ids; a parallel
reviewable flag record (with a heuristic label and a human decision) is a lower-risk middle ground for
fuzzy conflicts. Knowledge review is the model for harvest/import from external providers.

## B5 · Agent-safety hooks

- **Pre-run lesson guard**: a lesson that opens with "when" plus backticked text can *deny an agent's
  command before it runs*, showing the lesson as the reason ("stopped before it runs").
- **Proactive recall**: task-start recall and failure lookup injected by the client hook.
- **Pre-compaction save**: the client is guided to save durable memory before its context is compacted.
- Capture owns evidence fidelity and redaction; retrieval owns policy; MCP gives access but does not
  automatically capture terminal activity.

**Adapt**: musememory has `UserPromptSubmit` recall and post-tool hooks; the missing piece is a
**preflight** check that matches an about-to-run command against confirmed negative memories and returns
warn/deny with the memory as the reason.

## B6 · Honest integration claims

- A capability matrix per client: **access** (MCP memory read/write), **capture** (automatic recording),
  **guidance** (memory-use instructions) are separate columns; only verified hooks are claimed.
- `doctor` checks MCP, hooks and skills independently and reports each.
- A feature-placement rule keeps core thin: a new capture hook belongs to Capture or a thin adapter; a
  client config belongs to Interfaces; retrieval policy stays in Retrieval.

**Adapt**: musememory advertises many supported platforms. Split the claim into the same three
capabilities per platform, backed by per-capability doctor checks, so "supported" is falsifiable.

## B7 · Information-flow policy as a design constitution

- A four-level lattice `public < internal < sensitive < restricted`, with no-read-up, no-write-down,
  complete mediation, explicit identities, default deny, provider mediation, non-disclosure on denial,
  monotonic handling of derived data (summaries/indexes/embeddings inherit the highest input level),
  explicit declassification audited content-free, and integrity as a separate dimension.
- It is explicitly **design policy, not implemented enforcement**, lists ten prerequisites before
  enforcement may be claimed, and says a label on a row is not a boundary.
- Limits are repeated wherever the feature is documented and in `doctor` output: a filter for honest
  clients, not a security boundary against the same OS user.

**Adapt**: use as the template for classifying context originals and context packs (derived context
inherits the highest input classification). Honesty is the point: document the lattice and its
non-enforcement until the prerequisites exist.

## B8 · Case files

Explicit, human-authored records assembled from selected run IDs. They keep **observations**
(evidence) separate from the **conclusion** (interpretation), never auto-summarize, carry
`open | resolved | closed`, and export as JSON or Markdown with redaction. Linked runs are retained.

**Adapt**: an `evidence` record that groups memory IDs + originals under a question, with observations,
conclusion and unresolved questions as separate fields. Useful for incident reviews and drift audits.

## B9 · What NOT to adapt from Part B

- The desktop/TUI product surface: musememory already has a web studio and CLI.
- A "pet"/mood gimmick: no product value.
- Capturing every interactive shell globally: musememory is a memory engine, not a terminal recorder.
- Multi-language READMEs and release machinery: not mechanism.
- Enforcing an information-flow lattice before its prerequisites: keep it a documented design rule.

## B10 · Ticket map (see the register for full text)

| Ticket | Mechanism | Band |
| :--- | :--- | :--- |
| `T-601`–`T-609` | recoverable context: contract levels, originals store, more/query, audit, invariants, secrets, handoff, meter | P0–P2 |
| `T-610`–`T-614` | selection and budgets: focus selection, shared budget, consumer budgets, lazy tool descriptions, rerun pointer | P1–P2 |
| `T-615`–`T-619` | retrieval honesty: explain, abstention, applicable-signal scoring, recency tie-breaker, contradiction flags | P1–P2 |
| `T-620`–`T-625` | retention and agent safety: evidence compaction, pre-run guard, capability matrix, knowledge packs, information-flow note, case files | P1–P2 |

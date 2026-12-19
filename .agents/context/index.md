# 📖 musememory Context Index

> **Reading Directive**: Durable project truth for musememory lives in `./.agents/context/`. Start at this index, then load **only** the specific context file your active task requires.
>
> **Do not read or write `.memory/**`** — that directory is owned by the `musememory` engine itself and is out of scope for agent context work.

---

## Context Navigation Map

| File | Scope & Contents | When to Read |
| :--- | :--- | :--- |
| [`product.md`](./product.md) | Product scope, the live MCP tool matrix, the 7 task profiles, the CLI surface, and the trust gates an agent must assume | Understanding user commands, capabilities, and MCP protocols |
| [`architecture.md`](./architecture.md) | Dual-Scope storage (`.memory/`), SQLite DB, retrieval scoring formula, and file layout | System design, file locations, state machine, and data flow |
| [`brand.md`](./brand.md) | Persona profiles (`USER.md` archetypes), voice, and presentation rules | Writing prompts, terminal output copy, and user documentation |
| [`current.md`](./current.md) | Current shipped state (**v3.6.0** + active local wave status), test coverage, and active constraints | Before starting work on bugs, features, or refactors |
| [`decisions.md`](./decisions.md) | Locked architectural decisions (ADR-001 through ADR-018) and governance notes | Evaluating technical choices or refactors |
| [`roadmap.md`](./roadmap.md) | Milestones R14–R32, archived research conclusions (2026-12-06), and backlog boundary | Scoping new capabilities |
| [`ticket-plan.md`](./ticket-plan.md) | Active v4 register (`T-501`–`T-516`) — local intelligence, native acceleration, and hygiene | Planning or executing a v4 wave ticket |
| [`ticket-plan-context-economy.md`](./ticket-plan-context-economy.md) | Context-economy register (`T-601`–`T-625`); Wave 1 (`T-601`, `T-602`, `T-603`, `T-605`, `T-606`, `T-607`, `T-608`, `T-613`) filed as issues #637–#644 | Context-budget and recovery work |
| [`evidence-ledger.md`](./evidence-ledger.md) | Published claim verification ledger (`EVD-001`–`EVD-008`) | Checking empirical backing for product claims |
| [`../artifacts/bench-graph-baseline.md`](../artifacts/bench-graph-baseline.md) | Measured graph/dashboard baseline at 100/1k/10k memories, hypothesis verdicts, and the fix order for the instant-graph workstream | Before changing `src/ui.ts`, `src/graph.ts`, or the dashboard render path |

> **Archived research & historical registers (archived 2026-12-06)**:
> - Historical R17b/R18 register (`T-001`–`T-468`): `.agents/archive/ticket-plan-r17-r18-2026-10-14.md` (archived 2026-12-06).
> - Completed October 2026 deep-research briefs (`deep-research-agentic-memory-evolution.md`, `deep-research-memory-mechanisms-2026-09.md`, `deep-research-memory-adaptation-2026-10.md`, `deep-research-memory-improvement-2026-10.md`), teardowns, and competitive SOW: `.agents/archive/research-2026-12-06/` (archived 2026-12-06; durable conclusions captured in [`roadmap.md`](./roadmap.md)).
> - **Sole competition-attribution ledger**: [`docs/research/musememory-comparison.html`](../../docs/research/musememory-comparison.html).

---

## 📄 User-facing documentation (repository `docs/`)

| File | Audience | Purpose |
| :--- | :--- | :--- |
| [`docs/user-guide.md`](../../docs/user-guide.md) | Humans | The daily pair-programming loop: ground → constrain → capture. |
| [`docs/concepts.md`](../../docs/concepts.md) | Humans | Core concepts and the guarded 7-state lifecycle machine. |
| [`docs/team-getting-started.md`](../../docs/team-getting-started.md) | Humans | Team setup: server, auth, Docker pinned store, client recipes. |
| [`docs/roadmap.md`](../../docs/roadmap.md) | Humans | The sprint board (requested → planned → in progress → done). |
| [`docs/agent-reference.md`](../../docs/agent-reference.md) | **Agents** | The contract: install, file layout, mandatory session protocol, trust gates, failure semantics. |
| [`docs/cli-reference.md`](../../docs/cli-reference.md) | **Agents** | Every CLI command and every MCP tool — **generated** from `src/`. |
| [`docs/mcp-tool-matrix.json`](../../docs/mcp-tool-matrix.json) | **Agents** | The tool list as JSON — **generated** from `src/`. |
| [`claims.json`](../../claims.json) | **Agents** | Every countable claim — **generated** from `src/`. |

### Generated documentation is never hand-edited

`docs/cli-reference.md`, `docs/mcp-tool-matrix.json` and `claims.json` are
produced by `scripts/generate-claims.ts` and
`scripts/generate-cli-reference.ts`. Regenerate them after any CLI or MCP
change:

```bash
bun run claims:generate
```

`test/marketing_claims.test.ts` fails the build when the generated files and
the source disagree, when a published figure is stale, or when an agent-facing
document names a tool that does not exist.

### The website's agent-readable layer

`apps/website` publishes `llms.txt` (a curated map) and `llms-full.txt` (the
whole site as plain text). Both are generated from the built HTML by
`apps/website/scripts/build-llms-txt.ts`, so they cannot drift from the site.

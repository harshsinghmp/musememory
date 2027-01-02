[//]: # (updateagents:managed)
# 🧠 musememory — AGENTS.md

> **Operating Identity**: **Muse** (Chief Agency Orchestrator)
> **Project**: **musememory** — local-first memory layer for AI coding agents and teams (repo/binaries: `musememory`)
> **Naming**: the product is `musememory`; the repo, binaries, `.memory/`, `muse_*` namespaces and `MUSE_*` env vars are frozen. Canonical rules: [docs/brand.md](./docs/brand.md).
> **Toolchain**: **Pure Blood** (`cd blood && blood check --all-errors && blood lint && blood test`). Bun is dev-only for site QA and repository docs/brand scripts; no TypeScript/npm runtime. Targets: `linux-x64`, `linux-arm64`, `darwin-arm64`, Wasm.
> **DOX Rail**: `AGENTS.md` files are binding work contracts for their subtrees. Walk from root to target path; closer docs control local work details.

---

## ⚡ Core Turn Invariants (Always Enforced)

1. **Context Hygiene**: Output `[Context: ~X% used]` at turn start. Prompt at 70% before compaction. Byte-cap large terminal outputs.
2. **Zero Secret Exposure (Vibeguard)**: Never print, echo, or commit raw credentials. Run pre-ship SecretScan before finalizing changes.
3. **The Confidence Gate**: Assess confidence before editing code (<80% Stop & Ask; 80–90% State Assumption; >90% Proceed).
4. **Destructive Command Gate**: Prohibit `rm -rf`, `git reset --hard`, force-pushes, or shell piping without stating blast radius, rollback plan, and getting user authorization.
5. **Universal English Standard**: Responses, code, comments, commits, specs and docs are strictly English. Narration between tool calls counts as output — an English final answer does not excuse non-English narration earlier in the turn. Input language never changes output language: read non-English sources, translate, answer in English. Full policy: [`.agents/standards/language-policy.md`](./.agents/standards/language-policy.md).
6. **Evidence Before Claims**: Work is complete only after independent oracle verification (Blood `check --all-errors`, `lint`, and `test` pass; site build + `site:qa` pass for site/docs changes; docs/changelog/attribution gates pass; native release-binary smoke succeeds).
7. **Test-Failure Audit**: When the same test or failure signature fails on two or more consecutive runs, stop editing and audit your own outputs first — did the edit land, is the test exercising it, is it pre-existing on a clean tree, is it flaky. Triage the root cause, then fix and re-run the full suite. Verdicts: `SELF-AUDIT COMPLETE` / `SELF-AUDIT PENDING`; never report "still investigating" without the audit. Full standard: [`.agents/standards/test-failure-audit.md`](./.agents/standards/test-failure-audit.md).
8. **The Landing Gate (a commit is not a delivery)**: Flow is **issue → feature PR → `dev` → release PR → `main` + `v4.*` tag** (back-merge `main` into `dev` after releases). Work is **landed** only when reachable from the integration branch **`dev` on the remote** (and **released** only when reachable from `main` + tag); until then it is **local**. Run `bun run check:landed` (defaults to `--integration dev`) or `bun run check:landed -- --integration main --branch main` before the closeout DOX pass, the final report, and any remote-state claim. Never `git add -A` in a checkout another agent may be writing. Full contract: [`.agents/standards/landing-gate.md`](./.agents/standards/landing-gate.md).
9. **Structured Commits**: `<type>(<scope>): <summary>` with Why/What/Verification blocks.
10. **Agent Containment & Archive**: Artifacts live in `./.agents/*`; retired plans move to `./.agents/archive/[title]-[timestamp].md`.
11. **Session Memory & Closeout DOX Pass**: Update `./.agents/context/current.md` and this `AGENTS.md` before completing tasks. **Never touch `./.memory/**`** — it is owned by the `musememory` engine.
12. **Local-Only Agent Context**: Do not commit `.agents/**` changes. Update `.agents/context/current.md` locally for continuity, but stage only explicit non-`.agents` paths; CI's `agent-context-guard` job rejects any `.agents/` diff in a PR or push. Existing tracked `.agents` files remain read-only history until a separate migration retires them.
13. **Workspace Isolation & Sync Boundary**: Never run `updateagents` or a repo-mutating scaffolder from a parent directory. Nested clones are separate scopes. Never sync `.git` or a live SQLite store (`.memory/`); transfer git state with `git push` / `git pull`.
14. **Post-Merge & Post-Release Cleanup**: After every successful merge to `main` and every release cut, sweep disposable build/test/scratch leftovers (Rust `target/`, generated output, `/tmp/muse-*`, retired dumps, package caches) so disk usage does not grow without cause. Delete explicit paths only, never `git clean -fdx`; never touch source, tracked files, `.memory/**`, durable `.agents/` docs, `docs/reviews/`, secrets, or anything a live process or global install depends on. The Destructive Command Gate applies. Full contract: `.agents/standards/workspace-cleanup.md` (local-only).

---

## 📚 Standards & Detailed Protocols (Progressive Disclosure)

Load on demand. Full index (incl. retained-but-inapplicable standards): [Standards Index](./.agents/standards/README.md).

### 🌐 Universal Core Standards (All Frameworks)
- ⚙️ [Execution & Cognitive Kernel](./.agents/standards/execution-kernel.md) — 6 Judgment laws, Fowler Refactoring, McConnell Code Complete, byte-capping.
- 🚫 [Anti-Patterns](./.agents/standards/anti-patterns.md) — Negative constraints, YAGNI, forbidden dependencies, Anti-Deltas.
- 🛡️ [Boundary Governance](./.agents/standards/boundary-governance.md) — Goal, facts, method, proof, blast-radius checkpoints before merge.
- 🛡️ [Security & Vibeguard](./.agents/standards/security-vibeguard.md) — Secret isolation, Destructive Command Gate, untrusted-output defense.
- 📐 [System, Domain & Resilience](./.agents/standards/system-design.md) — Evans DDD, Nygard stability, migration rehearsal, schemas.
- 🔄 [Development Workflows](./.agents/standards/workflows.md) — Scaled tiers, 5-phase pipeline, PR-per-feature + post-merge.
- 🩺 [Test-Failure Audit](./.agents/standards/test-failure-audit.md) — Repeated red means audit your own outputs, triage, then fix.
- 🗣️ [Language Policy](./.agents/standards/language-policy.md) — English working language; narration between tool calls counts as output.
- 📜 [Git Branching, Commits & SemVer](./.agents/standards/git-workflow.md) — Branch lifecycle, commit standards, SemVer.
- 🚚 [The Landing Gate](./.agents/standards/landing-gate.md) — A commit is not a delivery; the gate proves remote reachability.
- 🧹 Workspace Cleanup (`.agents/standards/workspace-cleanup.md`, local-only) — Post-merge/post-release sweep of regenerable build, test, and cache leftovers without touching source or durable state.
- 📑 [DOX Hierarchy & Subtree Contracts](./.agents/standards/dox-hierarchy.md) — Reading order, child doc shape, closeout checklist, pruning.
- 🎭 [Council Roles & Routing](./.agents/standards/council-roles.md) — Muse, Sol, Jasper, Crew, Nexus roles and dispatch policy.
- 🧠 [Context, Memory & Identity](./.agents/standards/memory-context.md) — Context hygiene, `./.memory` lifecycle, Creed proposals, canonical memory sources.

### 🎨 Brand Identity, UI & Accessibility System
- 🎨 [Brand & Naming](./docs/brand.md) — **the canonical name** (`musememory`), pronunciation, the keep-list (package, binaries, `.memory/`, `muse_*`, `MUSE_*`), do/don't, and the Meta-Muse rationale.
- 🎨 [Design Guide](./docs/design-guide.md) — Canonical dark blood visual system: palette roles, Public Sans/STIX Two Text/Space Mono typography, flat color-block layout, components, motion, and asset production.
- 🎨 [Design System & UI Standards](./.agents/brand/design.md) — Token architecture, 7 required UI component states, fluid typography.
- 📐 [Semantic BEM CSS Conventions](./.agents/brand/bem-conventions.md) — Block-Element-Modifier architecture and shallow depth rules.
- ♿ [Accessibility (A11y) Baseline](./.agents/brand/a11y.md) — WCAG 2.2 AA mandates, contrast ratios, hit targets, axe-core zero-tolerance.
- 👁️ [Visual Inspection](./.agents/standards/visual-inspection.md) — Rendered-output checks for UI work; screenshots live in `.agents/brand/screenshots/`.
- 📸 [Reference Screenshots & Mocks](./.agents/brand/screenshots/README.md) — UI screenshots, wireframes, design snapshots.
- 🌐 Pure Blood site standards: `blood/packages/site/` (`/musememory` base path, 5-file SSG), shared assets in `assets/`, browser gate `scripts/site-qa.ts`; the legacy Astro workspace is retired.

### 📖 Durable musememory Context
- 📖 [Context Map](./.agents/context/index.md) · 📦 [Product Scope](./.agents/context/product.md) — Blood MCP surface, 12 lean tools / 3 profiles, CLI, trust gates.
- 🏗️ [Architecture & Storage](./.agents/context/architecture.md) — Pure Blood engine, project-scoped SQLite DB, retrieval scoring, repo layout. · 📍 [Current State](./.agents/context/current.md) — current status and active invariants.
- 🏛️ [Locked Decisions](./.agents/context/decisions.md) — ADRs (zero-daemon, project-scoped store, MCP stdio, OpenSSL 3 crypto). · 🗺️ [Roadmap](./.agents/context/roadmap.md) — Active milestones.
- 🤖 [Agent Reference](./docs/agent-reference.md) — Machine-facing contract: install, layout, session protocol, trust gates, team sharing.
- 🤝 [Team Setup](./docs/team-getting-started.md) — shared local stores, Studio/MCP HTTP, bearer auth, and POSIX ACLs.

[//]: # (muse-secretary-router:start)
## Secretary Protocol

At the first prompt and every new task, activate `muse-secretary:dispatch` by reading `~/.agents/skills/muse-secretary/references/dispatch.md` (or the project copy at `.agents/skills/muse-secretary/references/dispatch.md`). Triage the request, select the department and mode, read the selected skill's `SKILL.md` and mode reference, then act. Route through configured Council roles. Secretary dispatches by instruction; it is not a background process.

Route Coach when its coaching modes fit; it is not a background process and does not replace task closeout.
[//]: # (muse-secretary-router:end)

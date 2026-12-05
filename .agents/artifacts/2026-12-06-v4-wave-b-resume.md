# v4 Wave B — Autonomous Resume Brief (T-505, T-506)

> **Created**: 2026-12-06 02:37 IST (2026-12-05T21:07Z)
> **Reason**: the Gemini 4 Hydrogen worker quota reset at ~2026-12-05T23:02Z. A one-off scheduled run retries the delegation after the reset.
> **Baseline**: `dev` at `c331680` (Wave A landed). Working tree must be clean except untracked `docs/reviews/`.

## Preconditions (verify first)

1. `git status --short` — only `?? docs/reviews/` is allowed. If other edits exist, investigate before proceeding; they may be a worker's partial run.
2. `git log --oneline -1` — must be `c331680` or a later `dev` commit. Pull `origin/dev` with `git pull --ff-only` first.
3. If `feat/v4-okf-policy` exists:
   - If it has commits, inspect them and continue/review instead of recreating.
   - If it has no commits, delete it and recreate from `dev`.
4. Do **not** implement T-505/T-506 yourself. The user's standing instruction: Gemini 4 Hydrogen on High does the implementation; this session reviews, merges, and reports.

## Delegation

Use `delegate_task` with:

- `target.providerInstanceId`: `antigravity`
- `target.model`: `gemini-4-hydrogen`
- `target.options`: `{ "thought_level": "high" }`
- `isolation`: `shared` (T3 worktree provisioning is broken; never retry worktrees)
- `role`: `implementation`
- `title`: `v4 backlog B: T-505–T-506`

Task text to give the worker (verbatim or equivalent):

> You are the implementation worker for v4 Wave B in musememory. Work in the shared checkout at `/home/harsh/projects/github/musememory`. Do the work yourself; do not delegate.
>
> Context: musememory is Bun + TypeScript + SQLite, 100% local, zero-daemon. Integration branch `dev` at `c331680`, clean except intentionally untracked `docs/reviews/`. Read `AGENTS.md`, `.agents/context/ticket-plan.md` sections T-505 and T-506, and `.agents/artifacts/2026-12-06-v4-orchestration-brief.md` before starting. Wave A (T-502–T-504), T-501, and Wave 2 are landed.
>
> Branch: create `feat/v4-okf-policy` off `dev` (`c331680`). Shared checkout only.
>
> T-505 — OKF v0.2 export/import:
> - `memory export --okf <dir> [--split auto|file|type]` and `memory migrate okf <dir> [--dry-run]`.
> - Layout `<bundle>/memories/<type>/<slug>.md`; when a type exceeds 50 entries, emit stacked `<type>.md` with `<!-- okf-entry -->` escaping that is bijective; `x_muse` round-trip frontmatter; include `daily-summaries/`, `sessions/`, `metrics/overview.md` when present.
> - Bounded import: 50 MB/file, 64 MB/bundle, 10k files, depth 32; only the `memories/` subtree; path traversal blocked; dry-run writes nothing and returns `{would_import, skipped, failed}`.
> - 100-entry round-trip preserves content and metadata. Run Vibeguard `scanSecrets` on imported entries before persistence.
> - Regenerate `claims.json` / `docs/cli-reference.md`; add a CHANGELOG entry under Unreleased.
>
> T-506 — expiry policy presets and matchers:
> - Extend `src/retention/expiry_policy.ts` with `confidence_below` and `provenance` matchers.
> - Add `conservative`, `balanced`, `aggressive` presets.
> - Add `memory policy show` and `memory policy apply-preset <name> [--dry-run]`.
> - Preserve YAML compatibility, `pin`, and first-match-wins semantics. Dry-run makes zero writes; never auto-delete pinned or timeless constraints.
> - Fixture tests match only intended entries; presets are diffable; existing expiry tests unchanged.
> - Regenerate CLI reference; add a CHANGELOG entry.
>
> Constraints: no new runtime dependency unless genuinely required; never write `.memory/**`; never modify/delete `docs/reviews/`; no `git add -A`; no unrelated refactors; English only. Run targeted tests per ticket, then `bun test --timeout 20000 < /dev/null`, `bun run typecheck`, `bun run build`, `bun run docs:check`, `bun run claims:check`, `bun run cli:check`, `bun run changelog:check`, `bun run attribution:check`, and `bun run bin/musememory.ts scan-secrets src`. If counts change, `bun run claims:generate` and sync README numbers. Update `.agents/context/ticket-plan.md` to `DONE (local — PR pending)` only after tests pass. Push the branch and open one PR against `dev`; do not merge. If the same test or command fails twice, self-audit first per `.agents/standards/test-failure-audit.md`.
>
> Deliverable: per ticket — changes, files, exact test evidence, commit SHA; then branch, PR URL, head SHA, full-gate results, blockers.

If the delegation fails with the same quota message: report the new reset time and stop. Do **not** implement the tickets yourself and do **not** schedule another wake.

## Review and landing (only after the worker returns)

1. Inspect the branch and commits; confirm one commit per ticket and no unrelated edits.
2. Run the full gate locally (same commands as above). Fix only review-level issues, not missing features.
3. Open/reuse the single PR against `dev`. Confirm 7/7 checks in CI.
4. Squash-merge with the exact head SHA, then `git checkout dev && git pull --ff-only` and `bun run check:landed`.
5. Update `.agents/context/ticket-plan.md` (T-505/T-506 `DONE (landed via #NNN)` + evidence), `.agents/context/current.md` (session), and `.agents/artifacts/HANDOFF.md` (completed/next). Commit docs explicitly, push, rerun `bun run check:landed`.
6. Report: PR URL, squash SHA, landing-gate output, test counts, and remaining T-507–T-510.

## Hard invariants

- Never touch `.memory/**`; never delete `docs/reviews/`.
- Never `git add -A`; stage explicit paths.
- Never use the words landed/shipped/merged before `bun run check:landed` exits 0 on `dev`.
- Competition attribution stays only in `docs/research/musememory-comparison.html`.

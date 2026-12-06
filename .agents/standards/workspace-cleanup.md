# 🧹 Workspace Cleanup — Post-Merge & Post-Release Hygiene

> **Doctrine**: Every successful merge to `dev` and every release cut ends with a
> disposable-artifact sweep. Disk usage must not grow without cause. Cleanup may
> remove only regenerable leftovers — never source, tracked files, durable
> context, memory stores, or anything a live process depends on.

---

## 1. When to run

Run the sweep in the same session, immediately after:

1. A PR is squash-merged to `dev` **and** `bun run check:landed` exits `RESULT: LANDED`.
2. A release is cut or tagged.
3. A test/debug session leaves more than ~1 GB of regenerable debris, or the user asks.

The sweep is part of the closeout DOX pass, before the final report.

---

## 2. Safe to delete (regenerable only)

| Category | Examples | Rollback |
| :--- | :--- | :--- |
| Build trees | Rust `target/` with a sibling `Cargo.toml` or `CACHEDIR.TAG` | `cargo build`, `bun run native:build`, `bun run widget:build` |
| Generated web output | `.next`, `.nuxt`, `.svelte-kit`, `.turbo`, `.parcel-cache`, `coverage`, `.nyc_output` | next build/test |
| Project test temp | `/tmp/muse-*`, `mkdtemp` fixtures created by this project's tests | tests recreate them |
| Stale scratch | retired `.agents/artifacts/` drafts, local logs, throwaway dumps | archive durable material first; otherwise regenerate |
| Package caches | `~/.cache` entries and tool caches covered by the `muse-clean-system-cache` skill | re-download on next use |

`dist/` is **not automatically safe**: this repo's global `memory` binary symlinks
to `dist/index.js`. Delete it only when no global install or live process uses it,
and rebuild instead when in doubt.

---

## 3. Never delete

- Source, tracked files, `.git/`, lockfiles, or configuration.
- `./.memory/**` — engine-owned; never touched.
- `.agents/context/**`, `.agents/standards/**`, `.agents/brand/**`, and other durable docs.
- Untracked user deliverables such as `docs/reviews/**`.
- Secrets, credentials, auth state, or agent session snapshots.
- `node_modules` unless the user explicitly approves (reinstall cost, not a build cache).
- Any path a live process, dev server, widget, Studio child, or global install depends on.

---

## 4. Procedure

1. **Inventory with evidence**: `du -sh` the known build trees, `git status --short`,
   and `pgrep` for live `muse-widget`, `studio`, `cargo`, and dev servers.
2. **System caches**: use the `muse-clean-system-cache` skill. `--discover` first;
   a normal run may clear `SAFE`/`T1`, but `ASK`/`ASK!` selections require explicit
   user approval with real paths and sizes.
3. **Delete explicit paths only**: no `git clean -fdx`, no broad globs, no `rm -rf`
   without the Destructive Command Gate (blast radius + rollback + authorization).
4. **Verify**: deleted paths are gone; `git status` is unchanged apart from
   previously untracked deliverables; `df -h` shows the reclaimed space; the global
   CLI still runs if `dist/` was involved.
5. **Record**: closeout names removed paths, reclaimed bytes, and retained items
   with the reason they stayed.

---

## 5. Guardrails

- **Destructive Command Gate** applies to every deletion outside the skill's
  pre-approved `SAFE`/`T1` scope.
- **Re-validate before deleting**: skip a path that changed, became active, or is
  symlinked since discovery.
- **Never broaden a selection**: approved keys are deleted exactly; no "while we're
  here" additions.
- **Preserve the ability to rebuild**: if rollback needs network access the user may
  not have, say so before deleting.

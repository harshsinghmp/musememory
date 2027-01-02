# Roadmap

> Active direction for musememory after **`v4.1.1`** (2027-01-02).
> Release history lives in [`../CHANGELOG.md`](../CHANGELOG.md). Architecture and verified receipts live in [`../blood/README.md`](../blood/README.md).

## Current baseline: `v4.1.1` Pure Blood

Shipped and verified:

- Single native binary for `linux-x64`, `linux-arm64`, and `darwin-arm64`, plus `playground.wasm`, SBOMs, checksums, and keyless Cosign bundles.
- 12 lean MCP tools (7 read-only, 4 write, 1 destructive) and 3 profiles (`readonly`, `core`, `full`).
- Cited L0 hot cache with required refs, validation against live memory IDs or explicit external anchors, TTL, invalidation history, session injection, `memory://hot`, and Studio Hot Cache tab.
- Partial-word and multi-word substring fallback when FTS5 misses, plus duplicate-title hints on capture.
- Backup-first, parity-checked v11 to Blood v1 upgrade with rollback and ACL preservation.
- Single-page Pure Blood SSG (`index.html`, `404.html`, `styles.css`, `llms.txt`, `llms-full.txt`) built in about 4 ms.
- OpenSSL 3 `libcrypto` FFI backend for SHA-256, CSPRNG, Ed25519, AES-256-GCM, and constant-time compare.

## Shipped in `v4.1.1`

- Retired the legacy Astro workspace (`apps/website`). Fonts, brand images, showreel assets, and generators moved under `assets/` and `scripts/`.
- Tightened hot-cache citations: `cache_set` rejects unknown or deleted memory IDs unless the ref is an explicit external anchor. Multi-word partial fallback, `memory://hot`, Studio `/api/hot-cache`, and the Hot Cache tab are tested.
- Rewrote the README, primary docs, `llms.txt`, and the Pure Blood landing copy for the current binary-first repository.
- Archived superseded TypeScript launch, architecture, evidence, and security notes under `docs/archive/`.
- Added a CI job for Blood check, lint, tests, SSG build, and a Chromium/axe browser gate under `/musememory/`. The old Astro release gate is gone.

## Unreleased on `main`

- Universal auto-capture without `AGENTS.md`: fail-open `musememory hooks run`, ADR-006 merge-only `hooks install|uninstall|status` for generic `.agents/hooks.json` plus explicit Claude/Codex/Gemini/Cursor/OpenCode targets, an OpenCode/T3 plugin bridge that harvests SQLite sessions, and incremental `musememory harvest` for transcript files and OpenCode sessions with a hash+mtime ledger. No daemon, no model calls, no store creation, Vibeguard secret blocking, and content-hash dedup.
- Canonical session ingestion and automatic MCP wiring: `musememory ingest` (project + session + harness/agent metadata, cross-harness dedup, `.memory/ingested-sessions.json` ledger), `musememory connect --auto [--with-hooks]` (detect installed harnesses; merge-wire MCP + hooks without overwriting user config), and `install.sh --auto-wire`. MCP exposes tools; automatic turn capture comes from hooks/plugin/ingest/harvest.

## Next

### P2: Decide the legacy TypeScript/Bun boundary

The legacy `src/`, `bin/`, `test/`, and `dist/` surface still backs the Bun test baseline and migration parity checks. Removing it is a separate, explicit cutover. It should not be bundled with copy or CI changes.

Before removal:

1. Keep the Blood test suite and site gate green on `main`.
2. Keep at least one tagged `v4.x` release with the Blood binary and migration rollback verified.
3. Confirm no remaining CI job, script, or consumer needs the legacy TS CLI.
4. Archive or remove legacy docs and scripts in one reviewed change.

### P3: Blood platform follow-ups

- Track Blood post-1.0 package registry, audited TLS/crypto status, and native Windows runner.
- Keep the crypto backend on audited OpenSSL 3 `libcrypto` until upstream crypto is audited.
- Add browser checks if the site gains interactive islands. Today it is a static single page with CSS-only tabs.
- Continue cross-UID POSIX ACL soak tests on current Blood releases; the most recent recorded cross-UID soak was on Blood `0.0.26`.

## Non-goals

- No resident daemon, account, hosted memory service, or default network call.
- No reliance on a cloud embedding provider for core recall.
- No silent migration that deletes legacy data. Rollback stays available.

## How work moves

Changes go through a branch and pull request, then verify with the full gates:

```bash
export PATH="$HOME/.blood/bin:$PATH"
cd blood && blood check --all-errors && blood lint && blood test
cd .. && bun test --timeout 20000 && bunx tsc --noEmit
bun run site:build && bun run site:qa
bun run docs:check && bun run claims:check && bun run cli:check
bash scripts/check-attribution.ts
```

A commit is local until it is reachable from the integration branch on the remote. See `.agents/standards/landing-gate.md` for the repository landing gate.

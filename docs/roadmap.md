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

- Universal auto-capture without `AGENTS.md`: fail-open `musememory hooks run`, ADR-006 merge-only `hooks install|uninstall|status` for generic `.agents/hooks.json`, explicit Claude/Codex/Gemini/Cursor targets, Cline executable hook scripts for its nine lifecycle events, and an OpenCode/T3 plugin bridge that harvests SQLite sessions. `musememory harvest` covers whole-file JSON/JSON arrays, JSONL, plain text, OpenCode/Cursor SQLite, Cline task history, Codex metadata, and Copilot/Pi session ids with hash+mtime idempotency. No daemon, no model calls, no store creation, Vibeguard secret blocking, and content-hash dedup.
- Unified session ledger and retrieval filters: shared `.memory/sessions.json` written by `ingest`, `hooks run`, and `harvest`; `musememory sessions [list|show]`; `memory_context(action="search"|"recall"|"ranked")` accepts `session_id` and `harness` filters with SQL filtering on FTS5/substring/vector and no unfiltered vector fallback.
- Canonical session ingestion and automatic MCP wiring: `musememory ingest` adapter contract for extensions/bots/webhooks/CLIs/ADE runners; `musememory init [--dir] [--json]`; `musememory connect --auto [--with-hooks] [--only <csv>] [--init] [--status] [--uninstall|--disconnect]` detects config dirs/files and executables on `PATH`, merge-wires JSON plus Aider/Goose/Hermes YAML and Reasonix TOML, installs hooks/Cline scripts/OpenCode plugin, and reports detected/wired/unwired harnesses in `doctor`. `blood/install.sh --auto-wire` / `--wire <csv>` / `MUSEMEMORY_AUTO_WIRE=1` are explicit opt-ins. See [`install.md`](./install.md), [`harness-capability-matrix.md`](./harness-capability-matrix.md), and [`ingest-adapter-contract.md`](./ingest-adapter-contract.md).
- README and Pure Blood site “Give it to your agent” card with copyable prompt, direct commands, and harness matrix link.
- Studio SOW refresh: shared setup/session contracts in `muse.setup`, read-only `/api/sessions`, `/api/harnesses`, `/api/setup/status`, session/harness search filters, and Studio tabs for Sessions, Harnesses, and Setup with copyable agent setup steps and zero-daemon guidance.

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
- Add browser checks if the site gains interactive islands. Today it is a static single page with CSS-only tabs and a small copy-button script for the agent setup card.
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

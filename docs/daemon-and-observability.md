# Studio Observability and Operations

> **Audience:** operators running musememory locally or on a team host.
> The current **`v4.1.1` Pure Blood** binary has **zero background daemons**. This page replaces the legacy "agency daemon" guide with the observability surface that actually ships.

---

## 1. No resident daemon

There is no `memory daemon` command in the `v4.x` Pure Blood CLI. The product runs in-process:

- `musememory mcp` serves stdio MCP for one workspace.
- `musememory doctor` inspects store health, schema, ACLs, and crypto backend.
- `musememory studio` runs a foreground Studio HTTP server with the dashboard, API, SSE, and Streamable HTTP MCP. Stop the process and it is gone.
- `musememory site build` writes the static site once and exits.

The legacy TypeScript/Bun line had a daemon and SSE hub. Those commands are not part of the `v4.1.1` binary surface. If you need real-time notifications on a team host, run Studio in the foreground under your process supervisor and connect clients to its SSE endpoint.

## 2. Studio observability

Start Studio against a project store:

```bash
musememory studio --dir . --port 7777
```

Default bind is `127.0.0.1:7777`. For remote access, see [`team-getting-started.md`](./team-getting-started.md): bind explicitly and set a bearer token with `--token` or `MUSE_BEARER_TOKEN`, plus `--allowed-origins` for browser clients.

What Studio exposes:

| Surface | Purpose |
| :--- | :--- |
| Dashboard `/` | Store health cards, memory counts, search, capture, constraints, ADRs, provenance, profiles, exports, and the Hot Cache tab |
| `GET /api/health` | Liveness and store health |
| `GET /api/stats` | Lifecycle status from the MCP `lifecycle_status` action |
| `GET /api/hot-cache` | Active cited L0 hot-cache entries for the Hot Cache tab |
| `GET /api/events` | Server-Sent Events stream for Studio refresh |
| `POST /mcp` | Streamable HTTP MCP endpoint with bearer auth and Origin checks |

Studio shares the dark Blood `site_stylesheet()` tokens plus CSP defaults, keyboard-accessible controls, theme toggle, and a refresh button. Its Memories view filters by `session_id`/`harness`; Sessions, Harnesses, and Setup tabs expose the shared session ledger, detected/wired harness status, and copyable agent setup steps read-only. It is not the public website.

## 3. Health and diagnostics

Run doctor before and after any upgrade, ACL change, or migration:

```bash
musememory doctor --dir . --json
```

Useful fields:

- `healthy`: overall status.
- `engine`: `blood`.
- `schemaVersion`: expect `1001`.
- `dbPath`: expect `memory.blood.db`.
- `memoryCount`: active memory count.
- `aclDamaged`: false on healthy stores.
- `cryptoAudit`: expect `audited (OpenSSL 3 libcrypto via FFI)`.

The Blood database uses WAL mode with `busy_timeout = 5000ms`. If a write fails busy, inspect other processes holding the same store. Do not copy the database while a writer is active; use the backup flow in `musememory upgrade` or stop writers before copying the directory.

## 4. Hot-cache observability

Pin, read, and retire hot facts through MCP:

- `memory_state_write(action="cache_set")` requires `refs` and validates every ref.
- `memory_state_read(action="cache_get")` returns active, non-expired entries.
- `memory_state_write(action="cache_invalidate")` retires a pin and keeps history.
- `memory://hot` returns a fenced JSON snapshot of active entries.
- Studio `GET /api/hot-cache` and the Hot Cache tab show the same active set.

Session context injects active, non-expired facts. Expired and invalidated versions stay in history and are not injected. Check `memory_state_read(action="compaction_check")` after long sessions; it reports `{currentBytes, shouldCompact}` against the 16,384-byte `CURRENT.md` threshold.

## 5. Upgrade and CI behavior

The Blood `upgrade` command is narrower than the legacy Bun package upgrader:

```bash
musememory upgrade --store . --dry-run
musememory upgrade --store .
musememory upgrade --store . --rollback
```

- `--dry-run` performs zero writes and reports what would change.
- Apply creates `.memory/.backup-pre-blood-<stamp>/` with `MANIFEST.sha256`, imports legacy tables, rebuilds FTS5, and verifies row counts and content hashes.
- `--rollback` restores the latest backup.
- ACL masks are preserved; the engine does not call `chmod` or `chown`.
- `MUSE_UPGRADE_REEXEC=1` guards self-update re-exec loops.
- Legacy profile names (`coding`, `debugging`, `review`, `architecture`, `maintenance`) produce migration hints to `core` or `readonly`.

For CI, use the repository gates:

```bash
export PATH="$HOME/.blood/bin:$PATH"
cd blood && blood check --all-errors && blood lint && blood test
cd .. && bun test --timeout 20000 && bunx tsc --noEmit
bun run site:build && bun run site:qa
```

`bun run site:qa` is the browser gate for the Pure Blood single-page site. It checks the five built files, fonts, base-path URLs, keyboard focus, axe-core WCAG 2.2 AA, no-JavaScript readability, responsive reflow, and the 404 route.

## 6. PageIndex and retrieval notes

The legacy guide described a multi-depth PageIndex reasoning tree. Pure Blood keeps local-only PageIndex actions and deterministic retrieval in `blood/packages/retrieval/` and `blood/packages/mcp/`. The current recall path is FTS5 BM25 first, then case-insensitive substring fallback (single-word and multi-word), with tombstoned rows hidden in both paths. The complete action list is served by `memory_verify(action="describe")` and the MCP tool matrix.

## 7. Historical reference

The previous daemon/SSE and Bun lockfile upgrade details are preserved in the released CHANGELOG sections and the git history. They describe the legacy TypeScript/Bun surface, not the `v4.1.1` binary.

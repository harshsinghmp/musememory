# Benchmarks and Verification

This page reports measured numbers from this repository only. It does not name or rank other products. Every published figure traces to a test under `blood/`, a verification receipt in [`blood/README.md`](../blood/README.md), or a command in this document.

## `v4.1.1` Pure Blood measurements

Measured on `linux-x86_64` with Blood `0.0.30` and OpenSSL 3 `libcrypto`:

| Metric | Result | Evidence |
| :--- | :--- | :--- |
| Cold start (`--version`) | 2 ms | release receipt, `blood/README.md` |
| Legacy v11 open (15.4 MB) | 14 ms | release receipt |
| Binary distribution | Single native ELF, no JS runtime; dynamically links `libcrypto.so.3`, `libc`, `libm`, `libz`, `libzstd` on linux-x64 | `v4.1.1` release build checked with `ldd` |
| MCP `tools/list` tokens | 2,878 full, 1,596 compact, 866 lazy | recorded in `blood/packages/mcp` and `blood/README.md` |
| Migrated store size | 15.4 MB v11 to 11.1 MB Blood v1 | migration receipt |
| Migration parity | 3,927/3,927 hashes present, 0 missing | v11 fixture receipt |
| 10,000-entry shadow migration | 10,000/10,000 hashes matched; 1,369 ms backup + migrate + FTS5 | shadow run receipt |
| Warm CLI search after migration | 10 ms | shadow run receipt |
| Static site build | About 4 ms, 5 files (`index.html`, `404.html`, `styles.css`, `llms.txt`, `llms-full.txt`) | `blood test` site receipt |
| Wasm playground | 3,116 bytes raw, 1,782 bytes gzipped | `blood/README.md` |
| Native Blood tests | 57/57 pass, 0 failed | `blood test` on `0.0.30` |
| Background daemons | 0 | architecture invariant |

The `SiteClaims` defaults in `blood/packages/site/layout.blood` define the numbers interpolated into the static site; Blood site tests guard the rendered copy.

## Capability matrix

| Capability | Status in `v4.1.1` Pure Blood | Notes |
| :--- | :--- | :--- |
| Local-only storage | Yes | SQLite with WAL and FTS5 under `.memory/`; no cloud and no daemon |
| Project-local storage | Yes | `<project>/.memory/` is the resolved store root (plus existing `.musememory/` / `.muse-memory/` stores); hot-cache `global` is a logical row scope in the same DB |
| Team/shared project store | Yes | Multi-user POSIX ACLs on one host, or one Studio host with bearer-auth Streamable HTTP MCP at `/mcp`; never on a network filesystem |
| Lifecycle | Yes | 7 states; tombstones are restorable to candidate |
| Partial-word recall | Yes | FTS5 BM25 first, then case-insensitive substring fallback (`mode: "substring"`) |
| Multi-word fallback | Yes | Every term must appear as a substring in title or content |
| Cited L0 hot cache | Yes | Validated refs, optional TTL, invalidation history, session injection, `memory://hot`, Studio tab |
| MCP tool surface | Yes | 12 lean tools, 3 profiles, `full|compact|lazy` descriptions |
| Secret defense | Yes | Vibeguard 8 rule families, fail-closed on write |
| Crypto backend | Yes | OpenSSL 3 `libcrypto` via FFI; reported by `doctor` |
| Migration | Yes | v11 to Blood v1 with backup, parity gate, rollback, ACL preservation |
| Static site | Yes | Pure Blood single-page SSG, 5 files |
| Runtime language | Pure Blood | All product code, CLI, MCP server, storage, Studio, site SSG, and Wasm live under `blood/`; no Node/Bun/npm runtime |

## Reproduce

```bash
export PATH="$HOME/.blood/bin:$PATH"
cd blood
blood check --all-errors
blood lint
blood test
cd ..
bash scripts/build-site.sh release-site
bun install --frozen-lockfile          # dev-only browser QA tooling
bun run site:qa --dir release-site
bun run docs:check
bun run changelog:check
bun run attribution:check
```

Bun is used only for development QA and repository documentation gates; the shipped product and its release install path are the native Blood binary.

## Honesty rules

- Every number in a published surface must trace to a named Blood test, a verification receipt in `blood/README.md`, or a reproducible command in this document.
- Unmeasured values are written as "not measured", never estimated.
- Lab latency is not field latency. The machine and run date stay attached to the report.
- Capability rows describe this repository only. Competitor names, scores, and screenshots do not appear here.

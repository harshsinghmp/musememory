# Security Policy

musememory stores what an agent is told to remember, so a weakness here is a weakness in every session that reads the store back. This document states supported versions, the private reporting channel, scope, and the hardening already in place.

## Supported versions

| Version | Supported |
| --- | --- |
| **4.1.x** (Pure Blood native binary) | Security fixes land here. |
| **3.7.x** (legacy TypeScript/Bun package) | Legacy compatibility only; upgrade to `v4.x` for current fixes. |
| **≤ 3.6** | Unsupported. |

Release `v4.1.0` is published from [GitHub Releases](https://github.com/harshsinghmp/musememory/releases/tag/v4.1.0) as signed native binaries for `linux-x64`, `linux-arm64`, and `darwin-arm64`. Run `musememory --version` for the binary or `memory --version` for the legacy npm package.

## Reporting a vulnerability

Use GitHub private vulnerability reporting. Open the repository's [Security tab](https://github.com/harshsinghmp/musememory/security) and choose "Report a vulnerability". That private advisory is the only reporting channel. There is no security email address, and none should be inferred from `LICENSE`, package metadata, or a contributor profile.

Do not open a public issue, discussion, or pull request for a suspected vulnerability.

A useful report includes:

- affected version (`musememory --version`) and commit;
- surface involved: MCP server (stdio or Streamable HTTP), Studio API/UI, CLI, hot cache, migration/upgrade path, installer, or release artifacts;
- smallest reproduction and expected impact (confidentiality, integrity, availability, or a bypass of a documented gate);
- whether you want credit in the advisory and release notes.

## What happens next

| Stage | Target |
| --- | --- |
| Acknowledgement | 72 hours |
| Triage: severity, affected versions, scope | 7 days |
| Fix or written mitigation plan | 30 days |

These are targets, not a contract. If a target slips, the advisory will say why.

## Coordinated disclosure

We agree a disclosure date with the reporter, defaulting to 90 days from the report or the release containing the fix, whichever comes first. Credit uses the name or handle requested unless anonymity is preferred.

## In scope

- **The MCP server and transports:** stdio and Streamable HTTP at `/mcp`, profile enforcement, read/write separation, bearer-token authentication on Studio, browser-origin allowlisting, Host checks, request-directory confinement, and output fencing.
- **Hot-cache citations and trust gates:** validation of refs, secret scanning on values and refs, the `memory://hot` resource, and Studio `/api/hot-cache`.
- **The Studio dashboard:** CSP and security headers, same-origin checks, token enforcement when bound beyond loopback, and escaping of memory-derived fields.
- **The CLI and upgrade path:** Vibeguard secret scanning, argument handling, backup and rollback behavior, POSIX ACL preservation, and file modes.
- **Storage and crypto:** SQLite WAL handling, FTS5 query quoting, the OpenSSL 3 `libcrypto` FFI shim (`crypto_shim.c`), key generation, signing, AEAD, and constant-time compare.
- **Installer and release artifacts:** `blood/install.sh`, `SHA256SUMS` fail-closed behavior, optional Cosign verification, SBOM contents, and workflow supply-chain pinning.

## Out of scope

- **Forks and derivatives.** Report to the fork maintainer.
- **Social engineering** of maintainers, contributors, or users.
- **Store contents.** `.memory/` is user data. The engine fences stored text as untrusted data and blocks secret-shaped writes, but it cannot audit what a user, import, or agent intentionally stored. A secret, prompt injection, or false claim that stays inside its data boundary is a data problem, not an engine vulnerability, unless it escapes a documented gate above.

## Safe harbour

Research done in good faith under this policy is authorized. We will not pursue or support legal action against a researcher who works against their own installation or an authorized store, avoids privacy violations, data destruction, and service degradation for others, reports privately, allows the agreed fix window, and does not exploit a finding beyond the minimum needed to demonstrate it.

## Hardening already in place

- **Secret defense on write:** Vibeguard checks writes against 8 credential rule families and fails closed. Blocked values are not persisted or echoed.
- **Read/write separation:** 7 read-only tools, 4 non-destructive write tools, and 1 isolated destructive tool. Profiles are `readonly`, `core`, and `full`; read-only tools open SQLite read-only.
- **Hot-cache ground rules:** `cache_set` validates every ref against live, non-deleted memory IDs or explicit external anchors (`doc:`, `file:`, `url:`, `session:`, `anchor:`, `http://`, `https://`). Unknown refs fail before a row is written. Superseded and expired pins are not injected into session context.
- **Output fencing:** recalled memories, state files, and hot-cache resources are returned as untrusted data with fence tokens stripped.
- **Crypto backend:** SHA-256, CSPRNG, Ed25519, AES-256-GCM, and constant-time compare route through OpenSSL 3 `libcrypto` via `crypto_shim.c` instead of Blood's unaudited `std.crypto`. Release binaries dynamically link the system `libcrypto` library; `musememory doctor` reports the active backend.
- **ACL safety:** shared stores use ACL-compatible modes and atomic writes without `chmod` or `chown`; `doctor` reports ACL damage with repair guidance.
- **Studio hardening:** strict CSP, same-origin `/api/*` checks, and bearer auth when exposed beyond loopback.
- **Release verification:** native binaries, SBOMs, and `SHA256SUMS` are published with keyless Cosign bundles on `v4.*` tags.

## Related documents

- [`CONTRIBUTING.md`](CONTRIBUTING.md): development workflow and review expectations.
- [`docs/agent-reference.md`](docs/agent-reference.md): runtime gates and failure semantics.
- [`blood/README.md`](blood/README.md): Pure Blood architecture, typed effects, and verification receipts.
- [`docs/archive/legacy-typescript/crypto-inventory.md`](docs/archive/legacy-typescript/crypto-inventory.md): historical algorithm inventory from the legacy TypeScript line.

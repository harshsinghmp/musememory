# Upgrade & Learned-Memory Preservation Contract (`TS/Bun → Blood`)

> **Policy:** Zero runtime backward compatibility with legacy TS/Bun APIs, old 130-tool names, or old 7-profile names. **100% preservation of user learned memories** across `memory upgrade`.

---

## 1. User-Facing Experience

A user on `musememory v3.7.x` / `v4.x` (TypeScript/Bun) runs one command:

```bash
memory upgrade
```

That single command:
1. Detects the current install kind (standalone native binary or legacy TS/Bun install).
2. Downloads the platform-matched native Blood release binary (`musememory-<os>-<arch>`) straight from GitHub Releases, verifies its **SHA-256 checksum** and **Sigstore/Cosign signature** (same release signing model already used by `release-assets`).
3. Atomically replaces the executable (**Option A: 100% dependency-free native distribution** — no npm launcher, no `optionalDependencies`, no Node or Bun runtime anywhere).
4. Re-execs the newly installed Blood binary with `MUSE_UPGRADE_REEXEC=1` (recursion-guarded, identical pattern to `src/cli/upgrade.ts`).
5. Runs a **backup-first, one-way, non-destructive migration** across `~/.memory/` and every registered/discovered project `.memory/` store.
6. Verifies imported counts, hashes, and POSIX ACL masks before marking the store migrated.

No manual export/import, no lost memories, no second daemon.

---

## 2. Store Migration Algorithm (Zero-Loss Invariant)

```text
1. Pre-flight (read-only)
   - Inspect store permissions & POSIX ACL mask (never call chmod/chown on ACL paths).
   - If EACCES / mask mismatch and not owner/root: emit exact setfacl fix and SKIP this store
     (other healthy stores still upgrade cleanly; exit non-zero summary).
   - Acquire store lock (.lock) using nonce + PID stale-reap guard.

2. Immutable Backup Snapshot (before ANY write)
   - Copy existing .memory/ (memory.db, -wal, -shm, memories/*.yaml, CURRENT.md,
     USER.md, CORE.md, audit.jsonl, sources.json, claims.json, observations.jsonl,
     sync_pool/, mesh_links.json, enclaves/, originals/, settings.json)
     to .memory/.backup-pre-blood-<ISO-timestamp>/ using ACL-compatible modes.
   - Record SHA-256 manifest of every backed-up file.

3. One-Way Read-Only Import into New Blood Storage Engine
   - Read legacy SQLite v11 memory.db (plus reconcile any YAML-only entries missing from SQLite).
   - Preserve verbatim:
     * id, title, content, project, type, status (all 7 states), scope, tags
     * created_at, updated_at, valid_from, valid_to, expired_at, expires_at
     * salience, trust, provenance, evidence, verification, idempotency_key, content_hash
     * utility counters (retrieval_count, application_count, success/fail, regressions)
     * code anchors, ADRs, playbooks, conflicts, contradiction flags, cases, knowledge statements
     * CURRENT.md constraints/handoff, USER.md profile, CORE.md partitions
     * audit.jsonl hash-chain & monotonic seq
     * encrypted enclave vaults (ciphertext copied verbatim; never decrypted without key)
     * settings.json (remapping legacy profile names? NO — warn & default invalid profile to `core`)
   - Build new FTS/vector/graph indexes from scratch (never trust stale derived caches).

4. Post-Migration Verification Gate
   - Assert imported active/confirmed/tombstoned row counts == legacy source counts.
   - Assert sampled & total content_hash set matches source set (zero silent drops).
   - Assert POSIX ACL mask on new store dir/files stays >= parent default mask.
   - On ANY mismatch: keep backup intact, abort swap for this store, report exact error, exit non-zero.

5. Commit & Safe Cleanup
   - Atomically rename staging store directory/files into place.
   - Write store manifest version marker (`engine: "blood", formatVersion: 1, migratedFrom: "sqlite-v11"`).
   - Keep `.memory/.backup-pre-blood-<ts>/` until user runs `memory originals sweep` / explicit prune
     (so rollback is always trivial if anything looks wrong).
```

---

## 3. Binary Replacement & Distribution Matrix

| Platform | Target Artifact | Runtime Needed | Notes |
| :--- | :--- | :--- | :--- |
| Linux `x86_64` | `musememory-linux-x64` | None (native) | Primary dev/server target |
| Linux `arm64` | `musememory-linux-arm64` | None (native) | Raspberry Pi / ARM cloud |
| macOS `arm64` | `musememory-darwin-arm64` | None (native) | Apple Silicon |
| macOS `x86_64` | `musememory-darwin-x64` | None (native) | Intel Mac (optional if toolchain supports) |
| Windows `x86_64` | `musememory-windows-x64.exe` (or WSL note) | None (native) | Verify in Phase 0; Blood Windows support is currently experimental |

### Option A: 100% Dependency-Free Native Distribution (Locked)
- **No npm launcher and no `optionalDependencies` bridge.** End users install directly via GitHub Releases or `blood/install.sh` (`~/.local/bin/musememory` + `memory` symlink) with zero Node, Bun, or npm dependency.
- **Release cadence:** held strictly for a **major release** (no minor/patch release) once all porting, visual/a11y QA, and bug fixes are complete.
- Keep the `memory` and `musememory` binary names frozen.
- Keep `MUSE_*` environment variables that still apply to the lean engine (e.g., `MUSE_MCP_PROFILE=readonly|core|full`, `MUSE_TOOL_DESCRIPTIONS=full|compact|lazy`, `MUSE_UPGRADE_REEXEC=1`, `MUSE_AUTO_SAVE=0`).
- Existing TS/Bun `v3.x` users run `blood/install.sh` (or the final TS `memory upgrade` fetching directly from GitHub Releases) and then `musememory upgrade --dry-run` / `musememory upgrade` to migrate `.memory/` with zero memory loss.

---

## 4. What Is Deliberately NOT Preserved (Forward-Only)

- Legacy 130 flat MCP tool names (only the 12 lean tools exist).
- Legacy 7 MCP profiles (`coding`, `debugging`, `review`, `architecture`, `maintenance`).
- Legacy JS/TS programmatic exports (`dist/index.js` library API).
- Legacy `bun.lock` project-local dependency sync once users move to the standalone Blood binary (the upgrade command removes stale TS runner hooks only after the new binary passes `memory doctor`).
- Dual-write YAML mirror during normal runtime operations (replaced by the chosen new storage layout + on-demand human-readable `memory export --md` / `--okf`).

---

## 5. Acceptance Tests Required Before Shipping Upgrade

1. **Snapshot fixture test:** Populate a real TS `v3.7.1` store (all 7 statuses, expired/bi-temporal rows, negative lessons, ADRs, anchors, cases, knowledge statements, encrypted enclave, `audit.jsonl`, `CURRENT.md`, `USER.md`, `CORE.md`). Run Blood `memory upgrade --store <copy>` → assert **100%** count & `content_hash` parity.
2. **ACL preservation test:** Run upgrade on an ACL-shared `.memory/` (`user:<peer>:rwx`, `mask::rwx`) → assert `getfacl` still shows effective `rwx` for the peer user afterward.
3. **Failure/rollback test:** Inject a corrupt SQLite page or checksum mismatch → assert old store remains untouched, backup remains intact, exit code is non-zero, and zero partial files replace live state.
4. **Re-exec guard test:** Verify `MUSE_UPGRADE_REEXEC=1` prevents infinite upgrade loops.
5. **Dry-run test:** `memory upgrade --dry-run` performs **zero** writes and reports exact binary URL, checksum, and stores that would be migrated.

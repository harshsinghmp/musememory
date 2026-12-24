# ⚡ Real-Time Agency Hub, Daemon Observability & CI Upgrades

> **Copywriting Framework**: **QUEST** (*Qualify* → *Understand* → *Educate* → *Stimulate* → *Transition*)  
> **Target Audience**: Developers, DevOps Engineers, and AI Swarm Architects managing multi-agent environments, CI/CD pipelines, and hierarchical context retrieval.

---

## 1. Qualify: Is This Guide for You?

This guide is built for engineers and teams who:
- Run multiple AI agents simultaneously (e.g. Cursor + Claude Code + Antigravity) and want them to coordinate in real time.
- Want live SSE streaming of memory updates without hammering the filesystem with polling loops.
- Need automated CI/CD pipeline verification that enforces up-to-date memory engines with strict non-zero exit codes.
- Need token-efficient hierarchical reasoning over large documentation trees without blowing agent context windows.

---

## 2. Understand: Why Real-Time Coordination Fails

Most multi-agent systems suffer from two major bottlenecks:

### Problem A: Silent State Desynchronization
When Agent A solves a bug in Terminal 1, Agent B in Terminal 2 doesn't know about it until the developer manually re-prompts or refreshes context. Polling the filesystem burns CPU cycles and introduces file lock contention.

### Problem B: Broken CI Signals & Upgrade Blindness
Automated upgrade scripts in CI/CD often swallow errors or return exit code `0` even when registry lookups fail, dependencies fail to install, or unmasked secrets linger in configuration.

```
TRADITIONAL MULTI-AGENT INCOHERENCE:
┌────────────────────┐                   ┌────────────────────┐
│ Agent A (Terminal) │                   │ Agent B (Editor)   │
│ Resolves Auth Bug  │                   │ Still writing old  │
│ Writes to .memory  │                   │ auth code          │
└─────────┬──────────┘                   └─────────▲──────────┘
          │                                        │
          ▼                                        │
┌────────────────────┐                   ┌─────────┴──────────┐
│   Static Disk      │ ─── No Event ───► │ Amnesiac Desync    │
│   (No Stream)      │     Broadcast     │ (Duplicate Effort) │
└────────────────────┘                   └────────────────────┘
```

musememory replaces this with the **Real-Time Agency Hub (SSE)** and **Deterministic CI Signals**.

---

## 3. Educate: The Core Engine Features

### Pillar 1: Real-Time Agency Hub (`memory daemon`)
The daemon provides a high-throughput, Server-Sent Events (SSE) event bus running on `http://localhost:31338/events`:
- **Real-Time Fan-Out**: Whenever any agent captures, updates, or supersedes a memory, an event is instantly fanned out to all connected subscribers.
- **CSRF & Origin Security**: Origin validation strictly blocks unauthorized web browser requests and `null` origin headers from publishing events (`403 Forbidden`).
- **Clean Socket Teardown**: Sockets are tracked and destroyed immediately upon shutdown, preventing dangling socket leaks.
- **Port Collision Protection**: Validates integer port ranges (0–65535) and handles port collisions cleanly without uncaught exceptions.
- **Graceful Signal Handling**: Listens for `SIGINT` (Ctrl+C) and `SIGTERM`, shuts down listening sockets, and exits cleanly with status 0.

### Pillar 2: Hardened Upgrade & CI Verification (`memory upgrade`)
The upgrade CLI upgrades the global CLI, `~/.memory/`, every known project store, and owning Bun lockfiles in one run (`--global` / `--global-only` limits the run to global only), with predictable exit codes for both human terminals and CI/CD pipelines:
- **`memory upgrade --check`**: Read-only check across the global CLI, registered/discovered project stores (schemas & POSIX ACLs), and Bun lockfiles (never writes SQLite WAL/SHM sidecars). Exits `1` if the registry cannot be reached; otherwise advisory (`0`).
- **`--fail-on-update` / `--strict`**: Turns stale CLI versions, stale project lockfiles, outdated schemas, missing/unreadable registered projects, or ACL/permission failures into exit code `1`.
- **Re-Exec & Recursion Guard**: After upgrading the global package, re-execs the newly installed binary with `MUSE_UPGRADE_REEXEC=1` so store migrations run with the new release code without recursing.
- **POSIX ACL-Safe Repair**: Inspects stores before writing, never calls `chmod`/`chown`, repairs masks only when the current user has authority, and otherwise reports exact `getfacl`/`setfacl` remediation while continuing healthy targets.
- **5-Stage Progress Matrix**:
  1. *Vibeguard Security Audit*: Verifies zero leaked credentials in readable `CURRENT.md` and `USER.md`.
  2. *Package Manager & Bun Lockfile Sync*: Detects `bun`, `npm`, `pnpm`, or `yarn` for global CLI and refreshes owning `bun.lock`/`bun.lockb` via `bun update musememory@latest` (once per workspace root).
  3. *Synaptic Storage Alignment*: Migrates schemas and self-heals missing files using ACL-safe modes.
  4. *Agent Auto-Wiring*: Connects detected platforms (`cursor`, `claude-code`, etc.).
  5. *Per-Target Summary*: Reports scope, path, CLI version before/after, schema status, lockfile status, errors, and remediation.
- **Truthful Error Surfacing**: `RepairResult.errors` and per-target `errorKind`/`remediation` capture failures instead of swallowing exceptions; exits `1` if any required target fails.

### Pillar 3: Reasoning Tree PageIndex (`pageindex`)
Token-budget-aware hierarchical navigation over large Markdown document structures:
- **`maxDepth` Pruning**: Traversal stops cleanly at the requested tree depth, preventing expensive runaway walks on deep documentation trees.
- **3-Tier Disclosure Depths**:
  - `L1` (Compact): Node titles and high-level summaries without full citations. Ideal for rapid index scanning.
  - `L2` (Standard): Node summaries, section hierarchy, and key structural citations.
  - `L3` (Comprehensive): Complete section content, verbatim code snippets, and full citation accounting.

---

## 4. Stimulate: Seeing It In Action

### Launching the Daemon
Start the real-time agency hub on your default port:

```bash
# Start daemon with default port (31338)
memory daemon

# Or specify custom port with explicit binding
memory daemon --port 4000
```

### Subscribing to Memory Events
In any terminal, script, or browser dashboard:

```bash
# Listen to live SSE memory event stream
curl -N http://localhost:31338/events
```

### Checking for Updates in CI
Enforce that CI runs on the latest version of musememory (including project lockfiles, store schemas, and store permissions):

```bash
# Check global CLI, known project stores, and Bun lockfiles; fail CI if outdated or inaccessible
memory upgrade --check --strict

# Alias for --strict
memory upgrade --check --fail-on-update

# Or standard advisory check (still exits 1 if the npm registry cannot be reached)
memory upgrade --check
```

### Performing Self-Healing Upgrades
Upgrade the complete installation (global CLI + `~/.memory/` + all known project stores + owning Bun lockfiles) with dry-run protection:

```bash
# Preview all upgrade actions without making any writes (no installs, lockfile edits, or rewiring)
memory upgrade --dry-run

# Upgrade global CLI, global store, every known project store, and stale Bun lockfiles in one run
memory upgrade

# Restrict upgrade to the global CLI and ~/.memory/ only
memory upgrade --global-only
# (alias: memory upgrade --global)
```

---

## 5. Transition: Integrate Into Your Workflow

To integrate these capabilities into your daily engineering setup:
1. Add `memory upgrade --check --strict` to your GitHub Actions pre-commit or CI workflow.
2. Run `memory daemon` in a background terminal when running multi-agent swarms.
3. Configure your agents to use `L1` disclosure depth when exploring indexes and switch to `L3` only when reading detailed implementation files.

---

## 6. Context Savings Meter (`T-609`)

Shortened views produced through `produceShortenedView` append a content-free record (`{ t, source, tool, tokens_in, tokens_out, method, handle, recovered }`) to `.memory/context-meter.jsonl` (capped at `1 MiB`). When `memory_more` or `memory_query` reads a handle, a recovery event is appended and counted at most once per handle.

```bash
memory gain                       # today / this week / all time (UTC)
memory gain --json                # machine-readable summary
memory gain --price-per-million 5 # override reference input price ($/1M tokens)
```

Studio's Health view (`GET /api/context-savings`) reads the exact same `summarizeContextMeter` output so CLI and UI figures never drift.

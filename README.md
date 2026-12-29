<div align="center">

<a href="#what-musememory-does">
  <img src="./apps/website/public/brand/readme-banner.png" alt="musememory — persistent memory for AI coding agents that verifies itself" width="100%" />
</a>

<br />
<br />

# 🧠 musememory

![GitHub Release](https://img.shields.io/github/v/release/harshsinghmp/musememory?style=for-the-badge&logo=github&color=2563EB)
![NPM Version](https://img.shields.io/npm/v/musememory?style=for-the-badge&logo=npm&color=CB3837)
![Bun](https://img.shields.io/badge/Bun-latest-black?style=for-the-badge&logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-≥18.0.0-339933?style=for-the-badge&logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.6+-3178C6?style=for-the-badge&logo=typescript&logoColor=white)

![MCP Protocol](https://img.shields.io/badge/MCP-2025--11--25-green?style=for-the-badge&logo=anthropic)
![SQLite Engine](https://img.shields.io/badge/SQLite-Primary_DB-003B57?style=for-the-badge&logo=sqlite&logoColor=white)
![AST Graph](https://img.shields.io/badge/AST-CodeGraph_%26_Graphify-orange?style=for-the-badge&logo=diagram-project&logoColor=white)
![Architecture](https://img.shields.io/badge/Storage-Zero--Daemon_%2F_Local--First-0D9488?style=for-the-badge)

![CI Tests](https://img.shields.io/badge/Tests-2318%20Passed-brightgreen?style=for-the-badge&logo=checkmarx)
![Security](https://img.shields.io/badge/Security-Vibeguard_Zero--Leak-DC2626?style=for-the-badge&logo=shield)
![Agent Coverage](https://img.shields.io/badge/Agents-Majority%20Supported-4F46E5?style=for-the-badge&logo=openai)
![License](https://img.shields.io/badge/License-MIT-9333EA?style=for-the-badge)

**Persistent, local-first memory for AI agents and the projects they work on.**

[Visit the live site](https://harshsinghmp.github.io/musememory/) · [Docs](https://harshsinghmp.github.io/musememory/docs) · [Comparison](https://harshsinghmp.github.io/musememory/compare) · [Agent reference](https://github.com/harshsinghmp/musememory/blob/main/docs/agent-reference.md)

</div>

---

## Start here (60 seconds)

```bash
npx musememory connect     # detect your coding agents and wire the memory server into each
npx musememory doctor      # confirm the store, schemas and agent wiring are healthy
```

That is the whole setup. No account, no API key, no config file, no background
daemon — the store is two plain directories (`.memory/` in your project,
`~/.memory/` globally) that you can read, diff and commit.

Then, in any session with a connected agent:

```bash
memory context --query "how does auth work" --budget 2000
```

**What you get:** a memory that survives the session, is checked against your
real code before it is stored, and is withheld at recall if the code it cites
has since changed.

| | |
| :--- | :--- |
| **Install** | `npx musememory connect` |
| **Requires** | Node.js ≥ 18 or Bun ≥ 1.2 — nothing else |
| **Storage** | `.memory/` (project) + `~/.memory/` (global) |
| **Data leaves your machine** | Never |
| **Cost** | Free, MIT, no telemetry |

---

## 🏆 The Golden Sequence: Best-Practice Workflow for AI Agents

To get the absolute best results out of musememory across any AI coding agent (Cursor, Claude Code, Windsurf, OpenCode, Antigravity, Gemini CLI, Hermes, etc.), execute this end-to-end sequence:

```text
1. INITIALIZE & AUTO-WIRE → 2. PERSONA & PROFILE SETUP → 3. SESSION GROUNDING → 4. IN-FLIGHT TRACKING → 5. DECISION CAPTURE → 6. CONTINUOUS HARVESTING → 7. GOVERNANCE & AUDIT
```

### 1️⃣ Onboarding & Workstation Auto-Wiring
Connect all installed AI coding agents on your machine to musememory in one command:
```bash
# Wire musememory into every detected agent on your workstation with lifecycle hooks
npx musememory connect all --with-hooks

# Confirm ecosystem health, database schemas, and toolchain integrity
memory doctor

# Generate host hardware & toolchain terrain map for agent orientation
memory terrain --out .memory/system.md
```

### 2️⃣ Persona Archetype & Working Preferences
Establish your role and communication habits using sovereign templates with placeholders:
```bash
# Initialize standard developer profile (or designer / marketer / casual / custom)
memory user init developer

# Or initialize a custom profile with bracketed placeholders ([Name], [Role], [Preferences])
memory user init custom

# Inspect your rendered active profile
memory user get
```

### 3️⃣ Daily Agent Development Loop
In every active pair-programming session with an AI agent, follow this 4-step cadence:

1. **Ground Context (Session Start)**:
   Agent or prompt retrieves top-ranked architectural decisions, bug fixes, and active constraints:
   ```bash
   memory context "refactor auth middleware" --token-budget 2000
   ```
2. **Lock Active Working Constraints**:
   Keep track of invariants, WIP status, and tasks across session boundaries:
   ```bash
   memory current checkpoint "migrating session tokens to ed25519"
   ```
3. **Capture Non-Trivial Decisions & Bug Fixes**:
   Every time an architectural choice is made or a bug is resolved, capture it with inline Vibeguard secret defense:
   ```bash
   memory capture "Use ed25519 for session tokens; rs256 rejected due to key rotation latency" --project my-app
   ```
4. **Mark In-Flight Session Complete**:
   ```bash
   memory current done "Token migration completed and verified"
   ```

### 4️⃣ Compounding, Auditing & Knowledge Governance
```bash
# Harvest learnings and fix-pairs from all agent chat logs across your machine
memory learn

# Compile confirmed memories into Obsidian-compatible Markdown wiki pages
memory wiki compile

# Run native Vibeguard credential security audit (zero external dependencies)
memory scan-secrets

# Verify 5-pillar architectural health & clean database optimization
memory health
memory optimize
```

---

## What's new

> One flat list of what is current. Historical releases live in the
> [Changelog](./CHANGELOG.md) and the [GitHub Releases](https://github.com/harshsinghmp/musememory/releases) pages.

- **A merged pull request no longer turns a green check red.** The delivery gate
  used to ask whether a PR was still open, so a run that finished after the merge
  failed a release check even though its tests passed. A finished run now reports
  what actually happened.
- **Syncing with a peer stays inside the folder you name.** The sync pool used to
  read and write wherever a path pointed; it is now confined to the directory you
  give it. Incoming gossip packets must also prove who sent them, so a forged
  sender can no longer overwrite your memories.
- **The memory server is easier to maintain and harder to break.** The protocol
  surface was split into three focused modules — the tool catalog, the request
  dispatch table and the HTTP transport — and the main server file shrank from
  4,119 lines to 153. The Studio page's scripts, stylesheet and markup are now
  real files too, so a syntax error fails the build instead of shipping a broken
  page.
- **Dead code no longer looks like public API.** Twelve exported functions that
  nothing called were removed, and 92 helpers used only inside their own file
  stopped advertising themselves as part of the surface.
- **The website behaves the way visitors expect.** Copying the install command is
  announced out loud for screen readers, every navigation link lands on a real
  section, the Agents and Playground pages are linked and listed for search
  engines, the demo video reserves its space so the page no longer jumps while it
  loads, and a content security policy now limits what the site may load.

---

## 📑 Table of Contents

- [Start here (60 seconds)](#start-here-60-seconds)
- [🏆 The Golden Sequence](#-the-golden-sequence-best-practice-workflow-for-ai-agents)
- [What's new](#whats-new)
- [What musememory does](#what-musememory-does)
- [How it works](#how-it-works)
- [Key capabilities](#key-capabilities)
- [Where your memory lives](#where-your-memory-lives)
- [📖 Documentation map](#-documentation-map)
- [🔄 Complete lifecycle](#-complete-lifecycle-install--verify--connect--uninstall)
- [🔄 Upgrading & self-healing](#-upgrading--self-healing-maintenance)
- [👥 Team & multi-member setup](#-team--multi-member-setup)
- [🏛️ System capabilities & architecture](#-system-capabilities--architecture)
- [🌐 Cognitive Studio dashboard](#-cognitive-studio-dashboard-memory-ui--memory-studio)
- [🔌 CLI & MCP reference](#-cli--mcp-reference)
- [🧠 Shipped agent skills](#-shipped-agent-skills)
- [👤 5 role archetypes](#-5-role-archetypes-usermd)
- [🧪 Testing & verification](#-testing--verification)
- [🔐 Security](#-security)
- [🔮 Roadmap](#-roadmap)
- [📜 License](#-license)

---

## What musememory does

AI agents lose project context when a session ends. musememory keeps that context on your machine, where your tools can retrieve it during the next task.

Store working constraints, decisions, handoffs, and verified facts in one local memory layer. SQLite handles retrieval, while readable Markdown and YAML files keep the important context inspectable in Git.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                 AI Agents, Subagent Pods & Autonomous Swarms                 │
│        (Claude Code, Cursor, Antigravity, Windsurf, Codex, CLI)             │
└───────────────────────┬─────────────────────────────────────┬───────────────┘
                        │ MCP stdio / Terminal CLI            │ Local HTTP
┌───────────────────────▼─────────────────────────────────────▼───────────────┐
│                           musememory Core Engine                            │
│                                                                             │
│ ┌──────────────────────┐ ┌──────────────────────┐ ┌───────────────────────┐ │
│ │  Unified Context &   │ │ 5-Pillar Health Gate │ │ Autonomous Cognition  │ │
│ │  Knapsack Retrieval  │ │  & ADR Drift Sentry  │ │   & "Why" Reasoner    │ │
│ └──────────────────────┘ └──────────────────────┘ └───────────────────────┘ │
│ ┌──────────────────────┐ ┌──────────────────────┐ ┌───────────────────────┐ │
│ │   P2P Gossip Sync    │ │  Monorepo Workspace  │ │   Web Observability   │ │
│ │  (Vector Clock Mesh) │ │  Cross-Project Mesh  │ │ Studio (memory studio)│ │
│ └──────────────────────┘ └──────────────────────┘ └───────────────────────┘ │
│ ┌──────────────────────┐ ┌──────────────────────┐ ┌───────────────────────┐ │
│ │ Vibeguard Credential │ │ Dynamic Code Anchors │ │ Universal Migrator    │ │
│ │    Secret Defense    │ │ & Structural Hashes  │ │     (30 Engines)      │ │
│ └──────────────────────┘ └──────────────────────┘ └───────────────────────┘ │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │ Atomic SQLite & File I/O
┌──────────────────────────────────────▼──────────────────────────────────────┐
│                     Dual-Scope Storage Engine (.memory/)                    │
│                                                                             │
│  .memory/                                                                   │
│  ├── memory.db          # Primary SQLite database (WAL + FTS5 BM25)         │
│  ├── CURRENT.md         # Real-time working constraints & session handoffs  │
│  ├── USER.md            # Persona archetypes & working style preferences    │
│  ├── sync_pool/         # Zero-daemon shared P2P gossip pool drop folder    │
│  ├── mesh_links.json    # Explicit multi-repo cross-project mesh links      │
│  ├── sync_peers.json    # Peer agent vector clock causal tracking ledger    │
│  ├── audit.jsonl        # Append-only operational audit & compliance trail  │
│  └── memories/          # Dual-persisted human-readable YAML mirror         │
│      ├── m_1700000001000_auth.yaml                                          │
│      └── m_1700000002000_mesh.yaml                                          │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## How it works

Three steps, on a loop:

1. **Remember it** — when your assistant makes a decision or fixes a bug, musememory
   saves a short note about what changed and why.
2. **Check it** — before the note is stored, musememory confirms the file or function
   it mentions actually exists. Citations are structural fingerprints, not line
   numbers, so a refactor does not silently break the note.
3. **Hand it back** — next time you start work, musememory returns the notes that fit
   the task, sized to your token budget, not the whole archive.

If a saved fact no longer matches your code, musememory leaves it out and says so,
rather than serving it as if it were still true.

---

## Key capabilities

- 👤 **Persona & Style Grounding (`USER.md`)**: Configures your role (`developer`, `designer`, `marketer`, `casual`, `custom`) and communication preferences so AI models write code that matches your style.
- 📐 **Real-Time Active Constraints (`CURRENT.md`)**: Bi-temporal working constraints and invariant tracking synchronized on every mutation to eliminate amnesia during task handoffs.
- 💾 **SQLite Primary + Dual-Persisted YAML Mirror**: Sub-millisecond queries via SQLite with transparent human-readable `.yaml` files in `.memory/memories/` for seamless Git diffs.
- ⚖️ **Token Knapsack Retrieval**: Multi-factor scoring (applicability, verification bonus, AST graph overlap, time decay, due date urgency) tightly packed under prompt token ceilings.
- 🧭 **Optional Local Semantic Recall (`memory embed`)**: Point `retrieval.embedderUrl` at any OpenAI-compatible `/v1/embeddings` endpoint (llama.cpp server, Ollama, or hosted) to add a semantic cosine dimension to ranking. Embeddings are cached as float32 blobs inside SQLite, so nothing changes and no network call happens until you configure an endpoint.
- 🌐 **Pluggable AST CodeGraph & Symbol Indexing**: Native CodeGraph & Graphify integration that indexes codebase AST symbols, auto-tags memories, and awards graph overlap bonuses.
- 🌳 **Hierarchical Tree Retrieval & Progressive Disclosure**: Sharded tree partitions with 3-tier progressive disclosure (`L1` abstracts, `L2` summaries, `L3` full context) for massive knowledge bases.
- 📚 **Obsidian Markdown Wiki & Entity Graph Compiler**: Dual-persistence knowledge compounding compiling linked Markdown pages (`wiki/concepts/`, `wiki/entities/`) with bidirectional `[[wikilinks]]`.
- 🛡️ **Vibeguard Zero-Leakage Secret Scanner**: Regex-powered memory defense intercepting and rejecting API keys, AWS credentials, private keys, database URIs, and passwords before writes.
- 🔌 **Zero-Permission Auto-Wiring (the majority of coding agents)**: Automatically detects and wires Claude Code, Cursor, Antigravity, Windsurf, OpenCode, Codex, Gemini CLI, Hermes, and the rest of the tools developers actually use.
- 🔄 **Universal Memory Migrator (30 Engines)**: One-click migration across 30+ memory engines (`memory migrate --list`) with state preservation.
- 🎨 **Cognitive Studio Visual Dashboard (`memory ui`)**: Embedded zero-dependency web interface featuring 3D force-directed knowledge graphs, live `CURRENT.md` monitor, wiki reader, and persona editor.
- ⏰ **Proactive Nudges & Routines Scheduler**: Cron-invoked daily briefings, staleness policy tracking, and ambient open-loop trackers with zero resident background daemons.

---

## Where your memory lives

Everything musememory knows is a folder you can open, read, diff, back up, or commit.

```
.memory/                                  # project scope — travels with your repo
├── memory.db                             # SQLite: memories, anchors, graph edges, audit
├── memories/                             # one YAML file per memory — plain text, reviewable
├── CURRENT.md                            # active constraints, injected every session
├── USER.md                               # your persona and working preferences
├── observations.jsonl                    # append-only event log the harvester mines
├── audit.jsonl                           # tamper-evident write log
└── sync_pool/                            # zero-daemon shared gossip pool
~/.memory/                                # global scope — preferences that follow you
```

There is no server, no port, and no service to keep alive. Delete the folder
to delete the memory.

---

## Start with one command

> [!IMPORTANT]
> ### Always install and run with `@latest`
> To ensure you never execute an outdated or cached version, always explicitly append `@latest` when installing or invoking via NPX or Bun:
>
> ```bash
> npx musememory@latest install
> # (or with Bun: bunx musememory@latest install)
> ```
>
> This command automatically:
> 1. Initializes the SQLite primary database (`.memory/memory.db`) and `CURRENT.md` constraints file.
> 2. Auto-detects all installed AI coding agents on your machine.
> 3. Auto-wires the memory MCP server into installed agents with zero-permission auto-approval.
> 4. Scans for existing external memory stores (`memory migrate --list`) for instant migration.
>
> **Verify anytime**: `npx musememory@latest doctor`  
> **Explore Studio UI**: `npx musememory@latest ui` (Opens cognitive studio on port 2222)

---

### 📦 Persistent Installation Options

Always specify `@latest` across every package manager to ensure you run the newest engine capabilities and security patches:

```bash
# Option A: Global Workstation Install (Always use @latest)
bun add -g musememory@latest
# or with NPM:
npm install -g musememory@latest
# or with PNPM:
pnpm add -g musememory@latest
# or with Yarn:
yarn global add musememory@latest

# Option B: Local Project Dependency (Pinned in package.json)
bun add musememory@latest
# or with NPM:
npm install musememory@latest

# Option C: One-Line Shell Installer (Pulls latest release binary)
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/scripts/install.sh | bash

# Option D: Docker Container (zero-daemon MCP stdio; ~185 MB runtime image)
git clone https://github.com/harshsinghmp/musememory.git && cd musememory
docker build -t musememory .

# Pin your private host store as /data/.memory via MEMORY_DIR (no MUSE_HOME).
# For a single OS user: private 0700 store.
# --user keeps the 0700 host directory writable without chowning it to the image's muse UID.
mkdir -p .memory && chmod 0700 .memory
docker run --rm -i --user "$(id -u):$(id -g)" -e MEMORY_DIR=/data/.memory -v "$(pwd)/.memory:/data/.memory" musememory
# For multiple OS users sharing one local store, never chmod an ACL-managed store
# (chmod rewrites the POSIX ACL mask and hides named-user grants). Use ACLs instead:
#   PEER=openbot; OWNER=$(id -un)
#   setfacl -R -m "u:${PEER}:rwX" -m "u:${OWNER}:rwX" -m m::rwX .memory
#   find .memory -type d -exec setfacl -d -m u::rwx -m "u:${PEER}:rwX" -m "u:${OWNER}:rwX" -m g::--- -m m::rwX -m o::--- {} +
# Verify with `musememory doctor`; it reports ACL mask mismatches with exact repairs.

# Or run via Docker Compose (mounts ./.memory:/data/.memory, sets MEMORY_DIR=/data/.memory, command: ["mcp"]).
# Compose maps ${MUSE_UID:-1000}:${MUSE_GID:-1000}; pass your own IDs when they differ.
MUSE_UID=$(id -u) MUSE_GID=$(id -g) docker compose run --rm -i musememory

# On-demand CLI healthcheck against the pinned volume (no background daemon)
docker run --rm --user "$(id -u):$(id -g)" -e MEMORY_DIR=/data/.memory -v "$(pwd)/.memory:/data/.memory" musememory doctor --json
```

---

## 📖 Documentation map

Two layers, on purpose. **Human docs** are narrative and explain *why*.
**Agent docs** are contracts: exact commands, exact tool names, exact failure
behaviour, with nothing to interpret. An agent should never have to read a
prose paragraph to learn a flag name.

### For agents — read these

| Document | What it gives you |
| :--- | :--- |
| **[Agent reference](docs/agent-reference.md)** | The contract: install, file layout, mandatory session protocol, trust gates, failure semantics. |
| **[CLI & MCP reference](docs/cli-reference.md)** | Every command and every MCP tool, generated from the source. |
| **[`mcp-tool-matrix.json`](docs/mcp-tool-matrix.json)** | The tool list as JSON, for programmatic consumption. |
| **[`claims.json`](claims.json)** | Every countable claim, generated from `src/` — tool, platform and test counts. |
| **[`llms.txt`](https://harshsinghmp.github.io/musememory/llms.txt)** | The website, for agents. `llms-full.txt` is the whole site as plain text. |

### For humans

| Guide | Intent & Framework | Target Audience |
| :--- | :--- | :--- |
| 🧠 **[Core Concepts & Architecture](docs/concepts.md)** | **ACCA Framework**: Explains the guarded 7-state lifecycle machine, dual-scope engine, knapsack scoring, and zero-daemon architecture. | Tech Leads, Architects, Evaluators |
| 🛡️ **[Failure Attribution & Negative Mining](docs/failure-attribution-and-negative-mining.md)** | **QUEST Framework**: Scoped attribution, decaying strikes, trajectory fix-pair mining, HOT.md compounding, and logarithmic frequency ranking. | AI Engineers, Systems Architects |
| 🛠️ **[Developer Daily User Guide](docs/user-guide.md)** | **QUEST Framework**: The 3-phase daily pair-programming loop (`/muse-ground` → `CURRENT.md` → `/muse-capture`). | Solo Developers, Daily AI Coders |
| ⚡ **[Retrieval Performance & Guardrails](docs/retrieval-performance-and-limits.md)** | **QUEST Framework**: WeakMap token sets, memoized runtime anchors, dirty-gating, limit clamping, and dry-run safety. | Platform Engineers, AI Architects |
| 🏛️ **[Living Architecture & Drift Auditing](docs/living-architecture-and-drift.md)** | **ACCA Framework**: Binding ADRs to line-independent code anchors, write-time `base_path` normalization, and pure read-path drift sentry. | System Architects, Tech Leads |
| ⚡ **[Real-Time Daemon & Observability](docs/daemon-and-observability.md)** | **QUEST Framework**: Real-time SSE event hub (`memory daemon`), CI upgrade gates (`--check`, `--strict`), and PageIndex depth parameters. | Swarm Engineers, DevOps, Builders |
| 👥 **[Team Quickstart & Deployment Guide](docs/team-getting-started.md)** | Single-host server deployment, systemd/Docker setups, and per-editor client recipes (Cursor, Opencode, Claude Code, Antigravity, Windsurf). | Engineering Managers, Team Leads |
| 🏛️ **[Team Slice Wiring & Architecture](docs/architecture/team-slice-wiring.md)** | Technical deep-dive into in-process SQLite WAL vs corrupted network mounts. | Infrastructure Engineers, Systems Architects |
| 📊 **[Capability Comparison](https://harshsinghmp.github.io/musememory/compare)** | 14-capability comparison of local-first memory against vector stores, graph platforms and session search. | Decision Makers, Evaluators |

---

## 🔄 Updating the System, Project & Packages

Keep musememory and all your connected AI coding agents at peak cognitive performance with automated updates, self-healing environment repairs, and consistent `@latest` versioning.

### 1️⃣ Updating the Global Package / Workstation CLI
Always use `@latest` across every package manager to pull the newest releases:

```bash
# ⚡ Method 1: Autonomous Self-Healing Updater (Recommended)
memory upgrade
# or with NPX zero-install:
npx musememory@latest upgrade

# 📦 Method 2: Explicit Package Manager Upgrade (Always specify @latest)
bun add -g musememory@latest           # Bun (Fastest)
npm install -g musememory@latest       # NPM
pnpm add -g musememory@latest          # PNPM
yarn global add musememory@latest      # Yarn

# 🌐 Method 3: One-Line Shell Script Update
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/scripts/install.sh | bash
```

#### What `memory upgrade` automatically handles:
1. **Complete Installation by Default**: A plain `memory upgrade` / `memory update` upgrades the global CLI/package, the global memory store (`~/.memory`), and every known project store (from `~/.config/musememory/projects.json` / `MUSE_PROJECTS_REGISTRY` plus bounded current-workspace discovery, deduplicated by resolved store path) in one run. It re-execs the newly installed binary for the store phase (guarded by `MUSE_UPGRADE_REEXEC=1`) so SQLite migrations run with the new release code.
2. **Global-Only Opt-In (`--global` / `--global-only`)**: Limit the run to the global CLI package and `~/.memory/` only, skipping project stores and project lockfiles.
3. **Package Manager & Bun Lockfile Sync**: Detects `bun`, `npm`, `pnpm`, or `yarn` for the global CLI, and refreshes every owning `bun.lock` / `bun.lockb` (once per workspace root) for projects that declare a registry dependency on `musememory` via `bun update musememory@latest` — never hand-editing lockfile text and never touching unrelated dependencies or projects without a lockfile.
4. **POSIX ACL-Safe Repair & Diagnostics**: Inspects each store with `inspectMemoryPermissions` before writing. Never calls `chmod` or `chown` on shared stores. Repairs ACL masks only when the current user has authority; otherwise leaves the store untouched, reports the exact `getfacl`/`setfacl` remediation, continues upgrading healthy targets, and exits nonzero.
5. **CI & Dry-Run Safety**: `--dry-run` makes zero writes (no installs, lockfile updates, store migrations, hooks, or agent rewiring). `--check --strict` / `--check --fail-on-update` checks the global CLI, project lockfiles, store schemas, and permissions read-only and exits nonzero when updates or fixes are needed. Missing or unreadable registered projects are reported explicitly instead of silently dropped.
6. **Self-Healing & Agent Auto-Wiring**: Recovers missing `memories/`, `CURRENT.md`, or `USER.md` files (using ACL-safe creation modes), migrates SQLite schemas, re-indexes AST code symbols, installs Git pre-commit hooks, and auto-wires detected coding agents.

---

### 2️⃣ Updating a Project / Workspace
To upgrade and synchronize memory inside a specific project repository:

```bash
# Update project-level dependency (pinned in package.json)
bun add musememory@latest
# or with NPM:
npm install musememory@latest

# Re-scan and re-wire all local project agent configurations
memory connect all

# Re-index symbol callgraphs and recompile Markdown wiki
memory reindex
memory wiki compile

# Inspect and verify active working constraints
memory current get
memory briefing
```

---

### 3️⃣ Updating the System & Memory Storage (Self-Healing & Migrations)
To audit, repair, or defragment the underlying SQLite database and knowledge files:

```bash
# Full ecosystem diagnostic and automated schema healing
memory doctor

# Optimize memory storage: prunes test noise, removes duplicates, runs SQLite VACUUM
memory optimize

# Scan and migrate legacy stores (30+ memory engines; run `memory migrate --list`)
memory migrate

# Check for updates read-only (exits 0 when reachable; add --strict / --fail-on-update to exit 1 when outdated or fixes are needed)
memory upgrade --check
```

---

## 🔄 Complete Lifecycle (Install → Verify → Connect → Uninstall)

Every command works with **zero installation** via `npx musememory@latest <cmd>` (or `bunx musememory@latest <cmd>`). Use plain `memory <cmd>` if installed globally.

### 1️⃣ Install & Auto-Wire
```bash
# Full setup: init .memory/, detect agents, wire MCP, scan for migratable stores
npx musememory@latest install

# Initialize workspace only (no agent wiring)
npx musememory@latest init
```

### 2️⃣ Verify & Health Check
```bash
# Comprehensive ecosystem diagnostic (storage, schemas, secrets, MCP wiring)
npx musememory@latest doctor

# Memory store breakdown and active briefing
npx musememory@latest stats
npx musememory@latest briefing
```

### 3️⃣ Connect Coding Agents (the majority of platforms)
```bash
# Scan workstation for installed AI coding agents
npx musememory@latest agents

# Auto-wire all detected agents with zero permissions
npx musememory@latest connect all

# Wire one specific agent explicitly
npx musememory@latest connect claude-code
npx musememory@latest connect cursor
npx musememory@latest connect antigravity
npx musememory connect windsurf
npx musememory connect opencode

# Claude Code lives under ~/.claude*, so it needs an explicit harness opt-in.
# Without this flag the Claude config is reported as skipped and nothing is written.
npx musememory connect claude-code --harness claude
```

### 4️⃣ Clean Uninstallation & Removal

<details>
<summary><b>🗑️ Complete Uninstallation & System Removal Steps</b> — <i>Click to expand</i></summary>

musememory can be cleanly and completely removed with zero trace left on your machine.

#### Step 1: Unwire Coding Agents (Zero-Trace MCP Cleanup)
Remove the memory MCP server configuration from every detected agent config file (`cursor`, `claude-code`, `antigravity`, `windsurf`, `opencode`, `codex`, etc.):

```bash
# Preview changes before modifying any configuration
npx musememory uninstall --dry-run

# Unwire all detected AI coding agents automatically
npx musememory uninstall

# Or unwire a single specific agent
npx musememory uninstall cursor
```

#### Step 2: Purge Memory Data & Stores (Optional)
By default, `uninstall` preserves your project `.memory/` data. To completely delete all memory files and databases:

```bash
# Unwire agents AND purge local project .memory/ directory
npx musememory uninstall --purge

# Remove global user profile and global memory store (~/.memory/)
npx musememory uninstall --global --purge

# Manual cleanup (equivalent):
rm -rf .memory/           # Local project store
rm -rf ~/.memory/          # Global user profile & store
```

#### Step 3: Remove Globally Installed Package
If you installed `musememory` globally via a package manager:

```bash
# If installed via npm:
npm uninstall -g musememory

# If installed via bun:
bun remove -g musememory

# If installed via yarn / pnpm:
pnpm remove -g musememory
yarn global remove musememory
```

#### Step 4: Clean Git Hooks & Directives (Optional)
If you installed the pre-commit transcript harvester hook or injected agent prompt directives:
- **Git Hook**: Delete `.git/hooks/pre-commit` (or restore your previous hook).
- **AGENTS.md**: Remove the `<!-- musememory:start --> ... <!-- musememory:end -->` block from your project's `AGENTS.md` file.

</details>

---

## 👥 Team & Multi-Member Setup

Deploy a shared persistent cognitive memory layer across your entire engineering team. All team members' coding agents (Cursor, Opencode, Claude Code, Antigravity, Windsurf) connect to a single host server running in-process SQLite over **MCP Streamable HTTP (2025-11-25, with 2025-06-18 compatibility)** with Bearer token authentication.

```
                    Central Team Server (`team.db` + `CURRENT.md`)
                                       ▲
                                       │ MCP Streamable HTTP (Bearer Auth)
         ┌───────────────────┬─────────┴─────────┬───────────────────┐
      Cursor              Opencode          Antigravity         Claude Code
```

### 1-Line Team Server Start
Run on your team's internal VM, build server, or workstation:
```bash
# Start server with individual or shared Bearer auth tokens
musememory serve --port 31338 --host 0.0.0.0 --tokens alice:tok_alice_123,bob:tok_bob_456
```

### 1-Line Client Recipe Generator
Generate ready-to-paste configurations tailored to each engineer's specific editor:
```bash
# Interactive editor selector
musememory connect

# Or output directly into console:
musememory connect --recipe --endpoint http://192.168.1.50:31338/mcp --token tok_alice_123
```

### Complete Getting Started & Architecture Guide
For full server setup (systemd service, Docker, reverse proxy), editor-specific client JSON configs, team memory scoping rules (`team.db` vs personal `tenant_<id>.db`), and prompt injection defenses, see:
- 👉 **[Team Quickstart & Deployment Guide](docs/team-getting-started.md)** — Step-by-step setup for Team Leads and Engineers.
- 👉 **[Team Slice Wiring & Architecture Spec](docs/architecture/team-slice-wiring.md)** — Technical deep dive into in-process SQLite vs networked mounts.

---

## 🏛️ System Capabilities & Architecture

### 1. Dual-Scope Storage (Local vs Global)
- **Local Workspace (`<project>/.memory/`)**: Repository-specific architectural decisions, bug fixes, active `CURRENT.md` constraints, and session timeline nodes.
- **Global System (`~/.memory/` via `--global` / `-g`)**: Universal developer preferences, cross-repo coding conventions, and global prompt patterns.

### 2. Deterministic 7-State Lifecycle Machine & Audit Ledger
All memory entries transition through a guarded state machine:
```
  [propose] ──► candidate ──► confirm() ──► confirmed ──► supersede() ──► superseded
                    │                           │
                    ├──► markStale() ───────────┤
                    │         │                 │
                    │         ▼                 ▼
                    └──►    stale            rejected
                              │
                              └──► delete() ──► [Purged from Disk + audit.jsonl logged]
```
Every mutation (`propose`, `confirm`, `supersede`, `mark_stale`, `reject`, `delete`, `link`) writes an immutable log record to `.memory/audit.jsonl`.

### 3. Knapsack Token Budgeting & Multi-Factor Scoring
Retrieval dynamically ranks knowledge using a calibrated multi-factor formula:
$$\text{Score} = 1.0 \times \text{Applicability} + \text{StatusBonus} + \text{VerificationBonus} + \text{GraphBonus} + \text{SalienceBonus} + 0.3 \times e^{-\frac{\Delta t}{90\text{ days}}}$$
The engine greedily packs ranked memories up to the requested `--token-budget` to guarantee zero prompt overflow.

When a local embedder is configured (`retrieval.embedderUrl`), a semantic cosine dimension (`0.5 ×` cosine similarity) joins the ranking, so paraphrases match even without shared trigrams. Leave the embedder unset and ranking is identical to the lexical behaviour above — no network calls, no new dependency.

### 4. Real-Time `CURRENT.md` Synchronization & Session Handoff
- Active constraint memories automatically mirror into `CURRENT.md`.
- In-flight task states, agent checkpoints, and active loops persist across terminal restarts, context compactions, and sudden interruptions.

### 5. Unified Compounding: Obsidian Wiki & Entity Graph
- **Obsidian Wiki Compiler (`memory wiki`)**: Compiles confirmed memory clusters into linked Markdown pages (`wiki/concepts/`, `wiki/entities/`) with bidirectional `[[slug]]` wikilinks.
- **Named Entity Extraction (`memory entities`)**: Automatically extracts persons, products, organizations, tools, and code symbols with co-occurrence edge weights.
- **PageIndex Reasoning Engine (`memory pageindex`)**: Indexes unstructured documents into hierarchical reasoning trees.

### 6. Universal Migration Engine (30 Memory Formats)
Auto-detects and ingests existing memory stores across 29 external engines:
```bash
# Auto-detect all external memory stores on your machine
memory detect

# List supported providers, or ingest and preserve state mappings
memory migrate --list
memory migrate --provider <id>
memory migrate --all
```
> See the live [capability comparison](https://harshsinghmp.github.io/musememory/compare) for the published page, and [`docs/research/musememory-comparison.html`](docs/research/musememory-comparison.html) for the research survey dossier (68 systems).

---

## 🌐 Cognitive Studio Dashboard (`memory ui` / `memory studio`)

musememory includes an embedded, zero-dependency visual graph studio and observability dashboard:

```bash
memory studio
# or alias:
memory ui --port 2222
```

Navigate to `http://localhost:2222` to access:
- 🌐 **3D Force-Directed Knowledge Graph**: Orbital canvas physics, degree-scaled node radii, and link relationship viewer.
- 🏥 **5-Pillar Project Health Gate**: Live architectural scorecard (Store Integrity, Native Anchors, Doc-Code Alignment, Anti-Pattern Sentry, Technical Debt) with A-F grading and PASS/WARN/FAIL status.
- 🏛️ **ADR Registry & Drift Inspector**: First-class Architecture Decision Records and bi-directional code ↔ documentation drift auditor.
- 🤔 **Autonomous "Why" Reasoner**: Traces historical evolution of symbols/files backwards through past bug fixes and trade-offs to explain architectural rationale before refactoring.
- 🤝 **P2P Gossip Mesh Topology**: Real-time peer vector clocks, local agent identity, and one-click broadcast/shared pool sync.
- 🕸️ **Monorepo & Cross-Project Mesh**: Workspace monorepo topology (pnpm, npm, bun, lerna), discovered package nodes, cross-project memory query, and contract drift audit.
- ⚡ **Active Invariants & Real-Time Handoff**: Live `CURRENT.md` monitor tracking in-flight session status and agent checkpoints.
- 📚 **Obsidian Wiki Browser**: Concept and entity page reader with full Markdown rendering.
- 👤 **Persona Studio (`USER.md`)**: 5 archetype picker (`developer`, `designer`, `marketer`, `casual`, `custom`) and live editor.
- 🔍 **Knapsack Retrieval Sandbox**: Interactive token budget simulator (500–6,000 tokens) with live prompt context generation.
- 📜 **Compliance Audit Ledger**: Live tabular feed of state transitions and audit logs.

---

## 🔌 CLI & MCP reference

<details>
<summary><b>🔌 CLI & MCP reference (generated from source)</b> — <i>Click to expand</i></summary>

The complete command and tool surface is **generated from `src/`**, not
transcribed by hand, so it cannot drift:

| Document | Contents |
| :--- | :--- |
| **[`docs/cli-reference.md`](docs/cli-reference.md)** | Every CLI command with its flags, and every MCP tool with its required parameters — grouped by purpose. |
| **[`docs/mcp-tool-matrix.json`](docs/mcp-tool-matrix.json)** | The MCP tool list as JSON, for programmatic consumption. |
| **[`docs/agent-reference.md`](docs/agent-reference.md)** | The contract an agent must follow: session protocol, trust gates, failure semantics. |
| **[`claims.json`](claims.json)** | Every countable claim, generated from `src/`. |

### The commands you will actually use

```bash
memory context [query] --token-budget N   # top-ranked context for prompt injection
memory search <query> --limit N           # ranked search with a score breakdown
memory capture "<text>" --project P       # persist a memory (secret-scanned, citation-verified)
memory propose "<text>" --project P       # propose a candidate without confirming it
memory confirm <id>                       # promote a candidate to confirmed
memory supersede <old_id> --with <new_id> # replace outdated knowledge, keep lineage
memory current get | set "<text>"         # read/write active constraints
memory link <id> --related <id1,id2>      # bidirectional relation between entries
memory audit [--operation OP]             # query the append-only audit ledger
memory doctor                             # full ecosystem health diagnostic
memory health                             # 5-pillar health gate with a letter grade (--project P to scope it)
memory verify <id> --strict               # run an entry's verification command
memory harvest "<text>" --project P       # distil a turn into a fix/decision unit
memory wiki compile                       # compile memories into an Obsidian wiki
memory benchmark                          # measured speed, quality and token-economy report
memory metrics [--json] [--limit N]       # per-tool MCP latency from .memory/metrics.jsonl (opt in: MUSE_METRICS=1)
```

### Benchmarks

Retrieval latency is published as a distribution, not a single value, by the
committed harness [`scripts/benchmark-retrieval.ts`](scripts/benchmark-retrieval.ts):
it builds a deterministic 2,000-entry corpus in a temp dir, runs a fixed query
set for warm p50/p95/p99 of `queryContext` and `hybridSearch`, grades the golden
recall fixture for retrieval quality, and records the machine it ran on. Every
run writes [`benchmarks/<date>.json`](benchmarks/) and regenerates the table in
[`docs/benchmarks.md`](docs/benchmarks.md) (last run recorded there: **2026-11-29**).

```bash
bun run scripts/benchmark-retrieval.ts --entries 2000 --iterations 30   # regenerate the table + report
bun bin/musememory.ts benchmark --iterations 50                         # in-process microbenchmark suite
```

### The 12 lean read/write-separated MCP tools

| Tool | Safety | When |
| :--- | :---: | :--- |
| `memory_context` | `RO` | **First turn (`action: "session"`).** Context, search, recall, read, ranked/tree search, query, recovery, orchestrate, episodes, enclave, overlays, lifecycle inspection. |
| `memory_code_read` | `RO` | Code intel, AST graph, anchors, drift, `why`, impact, PR context, bug clusters, tech debt, preflight checks. |
| `memory_knowledge_read` | `RO` | Wiki, entities, PageIndex search, ADRs, procedural and remediation playbooks. |
| `memory_state_read` | `RO` | Read `CURRENT.md`, compaction check, `USER.md`, `CORE.md`, settings. |
| `memory_provenance_read` | `RO` | Sources, claims, frozen runs, prompt templates, Gauntlet loop status. |
| `memory_verify` | `RO` | Audit, validate, strict verify, ROI, health, sentry, flaky tests, attestation, `describe`, `profiles`, detection. |
| `memory_sync_read` | `RO` | Peer sync broadcast/status, mesh status/query/audit, snapshot export. |
| `memory_capture` | `W` | Capture entries (default), negative lessons, observations, harvests, transcripts, sessions, feedback, curate, enrich, `verify`. |
| `memory_lifecycle_write` | `W` | Confirm, supersede/change, stale/end, correct, revert, reject, link, resolve conflict, archive, rehydrate, promote, consolidate, rollup, distill. |
| `memory_state_write` | `W` | Update `CURRENT.md`, checkpoints, handoffs, `USER.md`, `CORE.md`, settings. |
| `memory_ops_write` | `W` | Index graph/PageIndex, create anchors, compile wiki, record ADR/playbook/source/claim/freeze/loop, sync ingest/pool, mesh link (`operation: "link" | "unlink"`), migrate, connect. |
| `memory_destructive` | `DEST` | Isolated destructive gate: delete, forget, restore, import, disconnect PageIndex, reconcile anchors. |

Tools are exposed through 3 safety-separated profiles (`readonly`: 7 RO tools,
`core`: 11 RO + non-destructive write tools, `full`: all 12 tools). Select one
with `MUSE_MCP_PROFILE`. Call `memory_verify(action="describe", tool="<tool>",
sub_action="<action>")` for full per-action parameter and output schemas.

</details>

<details>
<summary><b>🧠 Shipped agent skills (<code>.agents/skills/</code>)</b> — <i>Click to expand</i></summary>

musememory ships with 11 turnkey Agent Skills designed for coding agents (Claude Code, Cursor, Antigravity, OpenCode, Codex, Gemini CLI, etc.) under `.agents/skills/`:

| Skill | Trigger Phase | Core Agent Responsibility |
| :--- | :--- | :--- |
| [`muse-ground`](.agents/skills/muse-ground/SKILL.md) | **Session Start** | Retrieves Top-$K$ relevant memories, active `USER.md` persona profile, and `CURRENT.md` constraints before writing code. |
| [`muse-capture`](.agents/skills/muse-capture/SKILL.md) | **During Fixes & Refactors** | Captures atomic fix/architecture memories, validates evidence, runs Vibeguard secret scan, and supersedes obsolete knowledge. |
| [`muse-current`](.agents/skills/muse-current/SKILL.md) | **Invariants & Handoffs** | Synchronizes hard constraints into `.memory/CURRENT.md` and persists structured handoffs across context resets. |
| [`muse-health`](.agents/skills/muse-health/SKILL.md) | **Hardening Gates & PRs** | Evaluates 5-pillar architectural health (store, anchors, doc/code alignment, negative sentry, debt) and outputs remediation checklists. |
| [`muse-drift`](.agents/skills/muse-drift/SKILL.md) | **System Architecture & ADRs** | Audits documentation $\longleftrightarrow$ code drift across 6 states, records living ADRs, and supersedes legacy architectural decisions. |
| [`muse-why`](.agents/skills/muse-why/SKILL.md) | **Refactoring & Historical Context** | Reconstructs historical rationale, synthesizes past bug fixes and accepted trade-offs, and audits recurring bug friction clusters. |
| [`muse-sync`](.agents/skills/muse-sync/SKILL.md) | **Multi-Agent & Swarm Gossip** | Coordinates cross-agent knowledge sync with whole-packet SHA-256 integrity, vector clocks, and P2P gossip mesh pool. |
| [`muse-mesh`](.agents/skills/muse-mesh/SKILL.md) | **Monorepo & Multi-Repo Mesh** | Discovers monorepo workspaces, resolves cross-package memories with badges, and propagates shared security constraints. |
| [`muse-graph`](.agents/skills/muse-graph/SKILL.md) | **AST Code Investigation** | Indexes `.codegraph`/`.graphify` symbols and queries symbol-matching decisions with `+0.2` graph overlap bonus. |
| [`muse-wiki`](.agents/skills/muse-wiki/SKILL.md) | **Knowledge Compounding** | Compiles confirmed memories into Obsidian-compatible Markdown pages (`[[wikilinks]]`) and entity co-occurrence graphs. |
| [`muse-brief`](.agents/skills/muse-brief/SKILL.md) | **Daily Hygiene & Loops** | Generates morning briefings, tracks 90/180-day staleness decay, and surfaces unresolved transcript commitments. |

</details>

<details>
<summary><b>👤 5 Zero-Fingerprint Role Archetypes (`USER.md`)</b> — <i>Click to expand</i></summary>

musememory maintains a persistent user profile (`~/.memory/USER.md` globally, or `.memory/USER.md` locally) to ground AI agents in your working style:

1. **`developer`** (Default): Code-first, direct, concise, runnable diffs, strict types, fail-fast mechanics.
2. **`designer`**: Visual hierarchy, CSS/Tailwind systems, GSAP animations, WCAG accessibility, Figma/tokens design tokens.
3. **`marketer`**: Conversion-rate optimization (CRO), punchy benefit-driven copy, SEO clustering, audience hooks.
4. **`casual`**: Plain English, jargon-free explanations, step-by-step guidance.
5. **`custom`**: Clean blank template ready for personalized instructions.

```bash
# View active profile
memory user get

# Initialize with a specific archetype
memory user init developer
memory user init designer --global

# Update user profile
memory user set "- Prefers TypeScript, Bun, and ultra terse responses"
```

</details>

---

## 🧪 Testing & Verification

```bash
bun install
bun test          # 2318 pass, 0 fail, 135364 assertions across 344 files
bun run typecheck # 0 static type errors
bun run build     # Clean bundled distribution build (dist/index.js)
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the branch/PR model, the per-commit gate, and the post-merge sequence. CI enforces [`.github/workflows/landing-gate.yml`](./.github/workflows/landing-gate.yml) (remote reachability), [`.github/workflows/sync-gate.yml`](./.github/workflows/sync-gate.yml) (PR base freshness), and `bun run attribution:check` ([`scripts/check-attribution.ts`](./scripts/check-attribution.ts)) alongside the test, type, and doc gates.

---

## 🔐 Security

Security fixes land on **3.6.x**; 3.5 and older are unsupported. The full policy —
supported versions, scope, response targets, coordinated disclosure and safe
harbour — is in [**SECURITY.md**](./SECURITY.md).

**Reporting a vulnerability:** open the repository's [Security tab](https://github.com/harshsinghmp/musememory/security)
and choose **"Report a vulnerability"** (GitHub private vulnerability reporting).
There is no security email address, and please do not open a public issue or pull
request for a suspected vulnerability.

| Stage | Target |
| :--- | :--- |
| Acknowledgement | 72 hours |
| Triage | 7 days |
| Fix or mitigation plan | 30 days |

Disclosure is coordinated: 90 days from the report or the release that fixes it,
whichever comes first. Already hardened: the MCP HTTP origin gate, request
directory confinement, fenced prompt/resource output, the Studio CSP and
same-origin gate, signature-first sync trust, constant-time token checks and
deletion reconciliation for the vector index — each with its evidence in [SECURITY.md](./SECURITY.md#hardening-already-in-place).

---

## 🔮 Roadmap

Work moves through four phases — requested → planned → in progress → done —
and ships as a pull request from `dev` to `main`.

| Phase | Status |
| :--- | :--- |
| 📋 Requested | none — open requests tracked on GitHub issues |
| 📅 Planned | deferred horizons live in `docs/roadmap.md` and ADR-016 |
| ⚡ In progress | none — `T-501`–`T-516` and `T-601`–`T-625` landed on `dev` |
| ✅ Done | `v3.6.0` on `main`; post-`v3.6.0` waves landed on `dev` |

**[Full roadmap →](docs/roadmap.md)** · [Live issues & milestones](https://github.com/harshsinghmp/musememory/issues) · [CHANGELOG](CHANGELOG.md)

---

## 📜 License

MIT License. Built for the AI Developer Ecosystem.

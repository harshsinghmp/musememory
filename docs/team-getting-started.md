# 👥 musememory — Team Quickstart & Deployment Guide

> **Audience**: Engineering Leads, Technical Directors, Team Heads, and Developers.  
> **Goal**: Deploy a central, persistent cognitive memory server for your engineering team and connect all team members' AI coding agents (Cursor, Opencode, Claude Code, Antigravity, Windsurf) in under 5 minutes.

---

## 1. Architecture Overview: Single Host vs. Corrupted Mounts

When deploying musememory for a multi-developer team, the storage topology is critical:

> [!CAUTION]
> **The Networked SQLite Trap**: Never mount SQLite database files over networked filesystems (NFS, SMB, CIFS, Google Drive, or Dropbox). SQLite Write-Ahead Logging (`-wal`) requires atomic POSIX shared-memory synchronization (`-shm`) and OS-level file locking. Network mounts lack these primitives and **will corrupt database headers and cause split-brain cache states**.

### The Production Standard: Single Host + MCP Streamable HTTP

Exactly **one machine or VM acts as the team host server**, owning `team.db` and the repository's shared constraints in-process. All team members connect remotely over LAN, VPN, or HTTPS via the **MCP Streamable HTTP Transport (2025-11-25 spec)** with **Bearer token authentication**.

```
                        ┌────────────────────────────────────────────────────────┐
                        │             Central musememory Host Server             │
                        │           `musememory serve --port 31338 ...`          │
                        │                                                        │
                        │   ┌────────────────────┐   ┌───────────────────────┐   │
                        │   │      team.db       │   │      CURRENT.md       │   │
                        │   │ (SQLite in-process)│   │  (Shared Constraints) │   │
                        │   └────────────────────┘   └───────────────────────┘   │
                        └───────────────────────────▲────────────────────────────┘
                                                    │
                   MCP Streamable HTTP (2025-11-25) │ Authorization: Bearer <token>
        ┌───────────────────────────┬───────────────┴───────────────┬───────────────────────────┐
        │                           │                               │                           │
 ┌──────┴──────┐             ┌──────┴──────┐                 ┌──────┴──────┐             ┌──────┴──────┐
 │    Alice    │             │     Bob     │                 │   Charlie   │             │    Dana     │
 │  (Cursor)   │             │ (Opencode)  │                 │(Antigravity)│             │(Claude Code)│
 └─────────────┘             └─────────────┘                 └─────────────┘             └─────────────┘
```

---

## 2. Team Head: Server Deployment (5 Minutes)

### Step 2.1: Install musememory on the Host Machine

On your shared internal server, VM, or developer bastion:

```bash
# Current stable (v3.7.1, TS/Bun):
bun add -g musememory@latest
# or: npm install -g musememory@latest

# Upcoming v4.x (Pure Blood standalone binary — zero Node/Bun required):
# See ../blood/README.md and blood/install.sh
```

### Step 2.2: Launch the Team Server

Choose one of two authentication modes:

#### Option A: Shared Agency Token (Quickest for small teams)
```bash
musememory serve \
  --port 31338 \
  --host 0.0.0.0 \
  --token "agency-shared-token-2026"
```

#### Option B: Per-Peer Tokens with Allowlisting (Recommended for production)
Maps individual tokens to developer names so all memory writes and audit logs are securely attributed to specific teammates:

```bash
musememory serve \
  --port 31338 \
  --host 0.0.0.0 \
  --tokens "alice:tok_alice_83f1,bob:tok_bob_94a2,charlie:tok_charlie_11c3" \
  --allowed-peers "alice,bob,charlie" \
  --allowed-origins "https://internal.mycompany.com"
```

### Step 2.3: Verify the Server is Responding

Run a quick health check from any machine on your network:

```bash
curl -X POST http://<SERVER-IP>:31338/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer <YOUR-TOKEN>" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'
```
You will receive an HTTP 200 response with `capabilities` and an `mcp-session-id` header.

### Step 2.4: Optional Docker Deployment (Pinned Store)

If you run musememory inside a container, mount the store directory directly and pin it with `MEMORY_DIR=/data/.memory` (there is **no** `MUSE_HOME` environment variable; `src/root.ts` reads `MEMORY_DIR` / `MUSEMEMORY_DIR` and `MUSEMEMORY_GLOBAL_DIR` / `MEMORY_GLOBAL_DIR`). Because `MEMORY_DIR` resolves directly to the mounted store root, the container never relies on an upward `.memory` scan.

Keep the host `./.memory` directory private (`chmod 0700 ./.memory`) **only when a single OS user owns and runs the store**. Do not use `chmod 0700`/`chmod 0600` on a POSIX ACL-shared store — chmod rewrites the ACL mask and hides named-user grants; use the ACL recipe in Step 2.5 instead. The multi-stage `Dockerfile` runs as non-root `muse` (UID `10001`) with `ENTRYPOINT ["bun", "/app/dist/index.js"]` and `CMD ["mcp"]`, with zero background daemon:

```bash
# Build the multi-stage runtime image (prod dependencies + dist bundle only)
docker build -t musememory .

# Run MCP stdio against the pinned host store.
# --user keeps the 0700 host directory writable without chowning it to the image's muse UID.
mkdir -p .memory && chmod 0700 .memory
docker run --rm -i --user "$(id -u):$(id -g)" -e MEMORY_DIR=/data/.memory -v "$(pwd)/.memory:/data/.memory" musememory

# Or use docker-compose.yml (mounts ./.memory:/data/.memory with MEMORY_DIR=/data/.memory).
# Compose maps ${MUSE_UID:-1000}:${MUSE_GID:-1000}; pass your own IDs when they differ.
MUSE_UID=$(id -u) MUSE_GID=$(id -g) docker compose run --rm -i musememory

# Run the healthcheck against the mounted store
docker run --rm --user "$(id -u):$(id -g)" -e MEMORY_DIR=/data/.memory -v "$(pwd)/.memory:/data/.memory" musememory doctor --json
```

> [!NOTE]
> The image itself defaults to non-root `muse` (UID `10001`) for container-owned volumes. When bind-mounting a private `0700` `./.memory`, the `--user "$(id -u):$(id -g)"` flag (or Compose's `MUSE_UID`/`MUSE_GID`) makes the process run as the host owner, so SQLite WAL files stay writable without `chown`ing the store to `10001`.

### Step 2.5: Shared Local Store Across OS Users (POSIX ACLs)

When several Linux/macOS users on the **same host** share one repository store — for example a repository owner (`harsh`) running CLI agents and an MCP server account (`openbot`) — grant access with a POSIX ACL rather than changing modes:

```bash
# Run as the store owner (owner of ./.memory)
PEER=openbot
OWNER=$(id -un)
setfacl -R -m "u:${PEER}:rwX" -m "u:${OWNER}:rwX" -m m::rwX ./.memory
find ./.memory -type d -exec setfacl -d -m u::rwx -m "u:${PEER}:rwX" -m "u:${OWNER}:rwX" -m g::--- -m m::rwX -m o::--- {} +
getfacl -p ./.memory
```

Grant both accounts by name in the default ACL. If the peer process creates a SQLite `-wal`/`-shm` sidecar or a store file, the owner needs a named grant to keep writing it.

> [!WARNING]
> Never run `chmod 0700` or `chmod 0600` on an ACL-shared store. On POSIX, `chmod` rewrites the ACL mask to `---`, keeping `user:openbot:rwx` in the listing but making it ineffective (`#effective:---`). The peer then fails with `EACCES: permission denied` when creating `.memory/memories` or writing store files.

Current musememory releases create new files/directories under an inherited default ACL with ACL-compatible modes, pre-create SQLite databases and `-wal`/`-shm` sidecars with ACL-compatible modes, and skip `chmod` on ACL-managed paths, so the grant stays effective across writes. A store damaged by an older build can be repaired without changing files by restoring the masks:

```bash
find ./.memory -type d -exec setfacl -m m::rwx {} +
find ./.memory -type f -exec setfacl -m m::rw- {} +
find ./.memory -type d -exec setfacl -d -m m::rwx {} +
```

Diagnose before repairing: `musememory doctor` exits non-zero and prints a `[PERMISSIONS]` section naming each path with an ACL mask mismatch or missing effective access plus the exact `setfacl` commands. MCP write failures (`EACCES`/`EPERM`) return the same failing path, diagnosis, and repair commands.

---

## 3. Generating Team Member Recipes

Rather than writing manual JSON for every developer, the team head can generate ready-to-paste recipes directly from the CLI:

```bash
musememory connect --recipe \
  --endpoint http://192.168.1.50:31338/mcp \
  --token tok_alice_83f1 \
  --peer alice
```

This prints formatted configurations tailored to each editor's exact schema requirements.

---

## 4. Team Member Setup: Editor-by-Editor Configurations

> [!NOTE]
> **Why do these configurations look slightly different?**  
> While all editors connect to the same HTTP endpoint and pass the same Bearer token, **each editor expects a different configuration filename, root key, and transport declaration**. Notice the highlighted differences below.

### A. Cursor

- **Config Path**: `~/.cursor/mcp.json` (global) or `<project>/.cursor/mcp.json` (workspace-level).
- **Format Nuance**: Uses root key `"mcpServers"`. Specify `"url"` and `"headers"`.

```json
{
  "mcpServers": {
    "musememory": {
      "url": "http://192.168.1.50:31338/mcp",
      "headers": {
        "Authorization": "Bearer tok_alice_83f1",
        "mcp-peer-id": "alice"
      }
    }
  }
}
```

### B. Opencode

- **Config Path**: `~/.config/opencode/opencode.json`
- **Format Nuance**: Uses root key `"mcp"`. **Requires `"type": "remote"`** so Opencode knows to use an HTTP stream instead of executing a local binary.

```json
{
  "mcp": {
    "musememory": {
      "type": "remote",
      "url": "http://192.168.1.50:31338/mcp",
      "headers": {
        "Authorization": "Bearer tok_bob_94a2",
        "mcp-peer-id": "bob"
      }
    }
  }
}
```

### C. Claude Code & Antigravity

- **Config Path**: `~/.claude/mcp_config.json` (Claude Code) or Antigravity MCP settings.
- **Format Nuance**: Uses `"mcpServers"`. **Requires `"transport": "http"`** explicitly declared; otherwise, the runtime assumes local stdio execution and errors.

```json
{
  "mcpServers": {
    "musememory": {
      "url": "http://192.168.1.50:31338/mcp",
      "transport": "http",
      "headers": {
        "Authorization": "Bearer tok_charlie_11c3",
        "mcp-peer-id": "charlie"
      }
    }
  }
}
```

### D. Windsurf / Codeium

- **Config Path**: `~/.codeium/windsurf/mcp_config.json`
- **Format Nuance**: Uses `"mcpServers"` with `"transport": "http"`.

```json
{
  "mcpServers": {
    "musememory": {
      "url": "http://192.168.1.50:31338/mcp",
      "transport": "http",
      "headers": {
        "Authorization": "Bearer tok_dana_44d5",
        "mcp-peer-id": "dana"
      }
    }
  }
}
```

---

## 5. Memory Scoping & Governance Rules for Teams

In a shared multi-agent workspace, **memory hygiene is non-negotiable**. If one developer's agent captures unverified thoughts or temporary hacks into the shared memory store, every teammate's AI will ingest them as authoritative truth.

### The Two Tiers of Memory

| Category | Storage Target | Examples | Policy |
| :--- | :--- | :--- | :--- |
| **Shared Team Memory** | Host `team.db` & `CURRENT.md` | • Accepted Architecture Decisions (ADRs)<br>• Verified bug root-cause fixes<br>• Team conventions & hard invariants<br>• Breaking migration notices | **High Bar**: Applies to all team members immediately upon write. Requires confirmation gate. |
| **Personal Developer Memory** | Local `tenant_<user>.db` or local `.memory/` | • Personal shell aliases<br>• Local tool paths & IDE keybindings<br>• Temporary debugging scratchpads<br>• Draft notes before code review | **Isolated**: Stays strictly on the developer's local machine; never uploaded to team memory. |

### The Golden Rule of Shared Memory
> **"If an instruction is written to shared memory, it affects all team members' agents on their very next prompt."**  
> Never capture transient debugging thoughts or unverified hypotheses into the shared team store.

---

## 6. Poisoning & Prompt Injection Defense

Because `CURRENT.md` is injected into every teammate's prompt on turn 1 (`get_context`), an unauthorized or malicious write acts as a prompt injection across the entire engineering department.

musememory enforces 4 built-in defense gates:
1. **Peer Attribution**: Every memory operation is stamped with the verified `mcp-peer-id` derived from their Bearer token.
2. **Audit Ledger**: All insertions, updates, and deletions append to `audit.jsonl` with cryptographic timestamps and actor identities.
3. **Vibeguard Secret Defense**: The server automatically blocks any write containing API keys, private keys, or passwords.
4. **Retention Score Gate**: Transient noise or low-quality text is automatically rejected before entering SQLite (minimum score: 0.30).

---

## 7. Troubleshooting

| Symptom | Cause | Solution |
| :--- | :--- | :--- |
| `401 Unauthorized` | Missing or malformed `Authorization` header | Ensure your editor config includes `"headers": { "Authorization": "Bearer <token>" }`. |
| `403 Forbidden` | Invalid token or peer not in `--allowed-peers` | Check that your token matches the server startup arguments and that your peer name is allowlisted. |
| `400 Bad Request` missing accept header | Client did not send MCP Streamable HTTP accept header | Verify your client supports MCP 2025-11-25 spec (`Accept: application/json, text/event-stream`). |
| Connection refused | Server not listening on `0.0.0.0` or firewall blocking port | Ensure server is started with `--host 0.0.0.0` and port `31338` (or your chosen port) is open in the firewall. |

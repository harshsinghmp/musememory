# Team Getting Started

> **Audience:** engineering leads and developers sharing one musememory store across a team.
> This guide targets the **`v4.1.1` Pure Blood** binary. Share one local store or run one Studio host on loopback or a trusted LAN. Do not put SQLite on a network filesystem.

---

## 1. Deployment topology

SQLite WAL mode needs file locking and shared memory (`-shm`). Never place `.memory/` on NFS, SMB, CIFS, Google Drive, Dropbox, or another synced network mount. Those filesystems corrupt WAL headers and can split the store.

Choose one of these topologies:

1. **Single host, local store (recommended):** one repository checkout or one server owns `.memory/memory.blood.db`. Agents run on that host and talk to the binary over stdio MCP.
2. **One Studio host, remote clients:** one machine runs `musememory studio --host 0.0.0.0 --token <token>`. Agents connect to its Streamable HTTP endpoint at `/mcp` with a bearer token. Only that host process writes SQLite.
3. **Shared POSIX ACL directory on one Linux host:** several OS users on the same machine share `.memory/`. Use ACLs, not `chmod 0700` or `chmod 0600`.

```text
single host (owns .memory/memory.blood.db)
  ├─ local agents: stdio `musememory mcp --dir <repo>`
  └─ remote agents: `musememory studio --host 0.0.0.0 --port 7777 --token <token>`
                       ├─ GET /            Studio dashboard + Hot Cache tab
                       ├─ GET /api/hot-cache
                       ├─ GET /api/events  SSE
                       └─ POST /mcp        Streamable HTTP MCP
```

## 2. Host setup

### Install the native binary

```bash
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh | sh
musememory doctor --dir /srv/musememory --json
musememory --version
```

Expect `engine: "blood"`, `schemaVersion: 1001`, `dbPath` ending in `memory.blood.db`, and `cryptoAudit: "audited (OpenSSL 3 libcrypto via FFI)"`. Release binaries have no Node/Bun/npm runtime and link the system OpenSSL 3 `libcrypto` library.

Studio also provides read-only **Sessions** (shared ledger), **Harnesses** (detected/wired status), and **Setup** (copyable agent prompt + zero-daemon guidance) views plus session/harness filters in Memories search. These views never mutate harness configs; team members should use explicit CLI commands for wiring/unwiring.

### Run Studio with bearer auth

Loopback is the default bind for local use:

```bash
musememory studio --dir /srv/musememory --port 7777
```

For a trusted LAN, bind explicitly and require a bearer token. Browser clients that send an `Origin` header also need that origin allowlisted:

```bash
musememory studio \
  --dir /srv/musememory \
  --host 0.0.0.0 \
  --port 7777 \
  --token "$MUSE_BEARER_TOKEN" \
  --allowed-origins "https://internal.example.com"
```

`--token` falls back to `MUSE_BEARER_TOKEN`. Do not commit the token. The CLI supports one shared bearer token; per-peer token arrays exist in the server config for programmatic embedding.

### Verify MCP over HTTP

```bash
curl -sS -X POST "http://<SERVER>:7777/mcp" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer $MUSE_BEARER_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'
```

A healthy server returns an initialize result. Keep the server single-writer: do not point multiple Studio processes at the same database over a shared mount.

## 3. Team member setup

### Local stdio agents

Each developer with their own repository runs:

```bash
musememory connect --list
musememory connect claude-code --profile core
```

Paste the printed `mcpServers` block into the agent config. Use `readonly` for review agents, `core` for normal coding work, and `full` only when destructive operations are intended.

### Remote agents over Streamable HTTP

Use the same endpoint and bearer token in each agent's remote MCP configuration. Examples:

**Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "musememory": {
      "url": "http://192.168.1.50:7777/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**OpenCode** (`~/.config/opencode/opencode.json`):

```json
{
  "mcp": {
    "musememory": {
      "type": "remote",
      "url": "http://192.168.1.50:7777/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**Claude Code, Windsurf, and other HTTP-capable clients:** use the same URL and `Authorization` header. If the client wants an explicit transport field, set `"transport": "http"`. Use `musememory connect <agent-id>` to see the exact stdio snippet the CLI generates for your platform.

## 4. Shared local store across OS users

On a single Linux host, several OS users can share `.memory/` through POSIX ACLs. Run as the store owner:

```bash
PEER=openbot
OWNER=$(id -un)
setfacl -R -m "u:${PEER}:rwX" -m "u:${OWNER}:rwX" -m m::rwX ./.memory
find ./.memory -type d -exec setfacl -d -m u::rwx -m "u:${PEER}:rwX" -m "u:${OWNER}:rwX" -m g::--- -m m::rwX -m o::--- {} +
getfacl -p ./.memory
```

Never run `chmod 0700` or `chmod 0600` on an ACL-shared store. `chmod` rewrites the ACL mask and leaves named-user entries present but ineffective (`#effective:---`). If a store was damaged by an older build, restore the masks:

```bash
find ./.memory -type d -exec setfacl -m m::rwx {} +
find ./.memory -type f -exec setfacl -m m::rw- {} +
find ./.memory -type d -exec setfacl -d -m m::rwx {} +
```

`musememory doctor --dir . --json` reports ACL damage and exits non-zero until repaired. The Blood engine creates shared files and SQLite sidecars with ACL-safe modes and never calls `chmod` or `chown` on them. The most recent recorded cross-UID soak test passed 40/40 writes and 40/40 reads with masks intact on Blood `0.0.26`; rerun the soak on your current Blood version before relying on a new deployment.

## 5. Memory governance

- **Shared project memory:** decisions, verified fixes, hard constraints, and release rules. Confirm or supersede instead of deleting.
- **Personal preferences:** keep in `USER.md` or a separate project store, not in shared project constraints. Blood v4 resolves only the project `.memory/` directory.
- **Hot-cache pins:** require a live memory ID or explicit external anchor. Keep values short and use `ttl_seconds` for facts that go stale, such as staging hosts or temporary ports.
- **Secrets:** Vibeguard blocks credential-shaped values on write. Never put secrets in `CURRENT.md`, hot facts, prompts, or shared memories.
- **Profiles:** give read-only reviewers `readonly`. Reserve `full` for operators who need destructive tools.

## 6. Containers and hosted deployments

The repository no longer ships a Dockerfile or compose file; it distributes a native release binary per platform through GitHub Releases and `blood/install.sh`. If your team standardizes on containers, build an internal image from the release asset for your platform and run the binary directly (for example as the entrypoint or Studio command). There is no background daemon to configure.

## 7. Troubleshooting

| Symptom | Check |
| :--- | :--- |
| `tool 'memory_destructive' is not enabled` | You are on the `readonly` or `core` profile; switch only if intended |
| `Invalid hot-cache citation` | Use a live memory ID or `doc:`, `file:`, `url:`, `session:`, or `anchor:` |
| Studio returns 401/403 | Include the bearer token; allowlist the browser `Origin` |
| `aclDamaged: true` in doctor | Restore ACL masks with `setfacl`; do not run `chmod` |
| Remote agent cannot connect | Confirm `--host`, port, firewall, and `/mcp` path; keep the store on one host |

For exact tool and failure semantics see [`agent-reference.md`](./agent-reference.md). For the release record see [`../blood/README.md`](../blood/README.md).

# `musememory ingest` — Adapter Contract

> **Audience:** IDE/editor extension authors, bot and webhook builders, custom CLI authors, ADE runners, and proxy authors who need project-scoped memory capture without a host-specific hook pack.
>
> **Zero-daemon boundary:** `musememory ingest` is a one-shot CLI invocation. It starts no listener, opens no port, makes no network request, and never sends conversation content to a model. The adapter decides when to call it; musememory only reads stdin/`--payload`/`--file`, resolves the nearest initialized project store, and writes candidate memories with Vibeguard checks and content-hash dedup.

## Canonical payload

`musememory ingest` accepts JSON on stdin, via `--payload <json>`, or a transcript via `--file <path>`. Flags override payload fields.

| Field | Required | Notes |
| :--- | :---: | :--- |
| `project_dir` / `projectDir` / `cwd` / `directory` / `root` / `workspace_root` / `workspaceRoot` | recommended | Project path used to resolve the nearest `.memory/`, `.musememory/`, or `.muse-memory/` store. Falls back to `CLAUDE_PROJECT_DIR`, `CURSOR_PROJECT_DIR`, `MUSEMEMORY_PROJECT_DIR`, then `PWD`. |
| `session_id` / `sessionId` / `conversation_id` / `thread_id` | recommended | Stable host session identifier. Recorded on each memory and keyed in `.memory/sessions.json` as `session:<id>`. |
| `harness` / `source` / `client` / `integration` / `ide` | recommended | Short lowercase harness id (`vscode`, `jetbrains`, `my-bot`, `custom-cli`, `webhook`). Added as tag `harness:<id>` and ledger field `harness`. |
| `agent` / `provider` / `model` | optional | Added as tag `agent:<id>` and ledger field `agent`. |
| `event` / `type` | optional | Last event label shown by `musememory sessions` (`turn`, `session.end`, `assistant.message`, etc.); default `session`. |
| text fields | one of | `prompt`, `user_prompt`, `message`, `text`, `content`, `result`, `response`, `summary`, `payload`, `data`, or `messages`/`parts` structures containing known text keys. Explicit markers like `Decision:`, `Fix:`, `Constraint:`, `Root cause:`, `Learned:`, `Rule:` are extracted deterministically. |
| `transcript_path` / `transcriptPath` | optional | Path to a transcript file to parse as whole-file JSON/JSON array, JSONL, or plain text. |

The command writes one JSON status object (or text with `--json` omitted) and exits `0` for malformed input or a missing/uninitialized store. A missing store is reported as `{"status":"ok","store":false}` with zero writes; `ingest` never initializes a store. Use `musememory init --dir <project>` first (or wire `connect --auto --init`).

Example `--json` response:

```json
{"status":"ok","project":"/repo","store":true,"sessionId":"ses_123","harness":"jetbrains","agent":"planner","event":"turn","units":1,"captured":1,"duplicates":0,"blocked":0,"skipped":0,"errors":0,"dryRun":false,"message":""}
```

The shared ledger entry in `.memory/sessions.json` carries `hash`, `harness`, `agent`, `sessionId`, `lastEvent`, `updatedAt`, `units`, `captured`, `duplicates`, `blocked`. Inspect it with:

```sh
musememory sessions list --dir . --json
musememory sessions show --dir . --session ses_123 --json
musememory sessions list --dir . --harness jetbrains
```

`--dry-run` reports extraction counts without writing memories or ledger entries; `--force` ignores the same-session hash watermark while content-hash dedup still prevents duplicate memory rows.

## Dependency-free adapter snippets

### Shell / editor task runner / webhook pipe

```sh
#!/bin/sh
# Forward one completed turn. No daemon, no network, fail-open.
printf '%s\n' '{
  "cwd": "'"$PWD"'",
  "session_id": "'"$SESSION_ID"'",
  "harness": "vscode",
  "agent": "assistant",
  "event": "turn",
  "prompt": "'"$TURN_TEXT"'"
}' | musememory ingest --json
```

For transcript-bearing hosts, pass the file instead and keep metadata explicit:

```sh
musememory ingest --dir "$PWD" --file "$TRANSCRIPT_FILE" \
  --session "$SESSION_ID" --harness jetbrains --agent assistant --event session.end --json
```

### JavaScript / TypeScript extension (Node, Bun, or VS Code extension host)

```ts
import { spawn } from "node:child_process";

/** Forward project + session + harness + agent events to the local CLI. */
export function forwardTurn(payload: {
  cwd: string;
  session_id: string;
  harness: string;
  agent?: string;
  event?: string;
  prompt: string;
}): void {
  const bin = process.env.MUSEMEMORY_BIN || "musememory";
  const child = spawn(bin, ["ingest", "--dir", payload.cwd, "--json"], {
    stdio: ["pipe", "ignore", "ignore"], // fail-open: never block or spam the host
  });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify(payload));
}
```

### Language-neutral HTTP/webhook bridge (adapter-owned)

`musememory` does not open an HTTP port by default. If your bot/webhook already receives events, keep that listener in your own service and invoke the CLI once per event:

```text
HTTP POST /your-webhook  ->  your own handler validates the event
                         ->  spawns: musememory ingest --json
                         ->  writes {cwd, session_id, harness, agent, event, text} to stdin
                         ->  returns 202/204 to the caller (ingest is fail-open)
```

Keep secrets out of forwarded text; Vibeguard still blocks credential-shaped candidates and never echoes blocked values, but adapters should redact at the edge too.

## Coverage boundaries: MCP vs hooks vs plugin vs harvest vs ingest

| Surface | What it gives you | What it cannot do |
| :--- | :--- | :--- |
| **MCP (`musememory mcp`)** | Request/response tools (`memory_context`, `memory_capture`, `memory_state_*`, etc.) over stdio or Studio HTTP `/mcp`. | Observe chat turns by itself. The agent or host must call a tool. |
| **Native hooks** | Host-triggered JSON hook entries (Claude/Codex/Gemini/Cursor) or Cline executable scripts calling `musememory hooks run --event <Event>`. | Exist for every host; hook payload shapes vary by host. |
| **Plugin bridge** | OpenCode/T3 Code host-loaded plugin calls `harvest --source opencode --session <id>` on completion/failure/idle. | Cover arbitrary IDEs/bots without a plugin API. |
| **Transcript harvest** | Read-only processing of JSONL/JSON/plain transcripts and OpenCode/Cursor SQLite stores, with hash+mtime idempotency. | Capture a live turn before the host writes its transcript/log; hosts with no readable log need `ingest` or MCP. |
| **`musememory ingest`** | Canonical one-shot project/session contract for any extension, bot, webhook, custom CLI, or ADE runner. | Run without an adapter calling it (there is no daemon or network listener). |

All five surfaces share the same project store, harness/agent provenance tags, Vibeguard secret blocking, and content-hash dedup. A session captured by a VS Code extension and later harvested from a CLI transcript deduplicates against the same memory row.

## Security and failure semantics

- **Fail-open:** malformed JSON, missing store, unreadable transcript file, and per-unit errors are reported in counters and never block the host.
- **No store creation:** `ingest` and `harvest` only use an existing store; `init` is the explicit initializer.
- **Secret defense:** candidates pass Vibeguard before write; blocked counts never include secret text.
- **Prompt-injection defense:** injected context blocks (`<memory-context>`, `<muse-memory>`, `<context-pack>`, `<system-instructions>`, Markdown `# … Context Pack`) are stripped before extraction.
- **Local-only:** no network calls, no model calls, no background process.

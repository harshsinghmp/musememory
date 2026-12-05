# Opt-In LLM Adapter (`T-513`)

`musememory` remains 100% functional without any LLM configured. All hot-path writes (`memory capture` / `propose`) and reads (`memory context`, `memory search`, MCP retrieval) are deterministic and never call an external model.

The opt-in adapter in [`src/intelligence/llm.ts`](../src/intelligence/llm.ts) adds synthesis and read-only advisory workflows on top of an OpenAI-compatible `/chat/completions` endpoint (including local `ollama` and `llama.cpp` servers).

---

## Configuration

Settings live under `intelligence.llm` in `.memory/settings.json` (managed via `memory settings`):

| Key | Default | Description |
| --- | --- | --- |
| `intelligence.llm.url` | _unset_ | HTTPS endpoint or loopback HTTP (`localhost`, `127.0.0.1`, `::1`). Accepts base `/v1` or full `/chat/completions` path. |
| `intelligence.llm.model` | _unset_ | Model identifier sent in `/chat/completions` payloads. |
| `intelligence.llm.apiKeyEnv` | `"MUSE_LLM_API_KEY"` | Environment variable name holding the bearer API key (optional for local loopback servers). |
| `intelligence.llm.timeoutMs` | `30000` | Request timeout enforced via `AbortController`. |
| `intelligence.llm.maxTokens` | `1024` | Completion token limit (`max_tokens`). |
| `intelligence.llm.temperature` | `0.2` | Sampling temperature (`0`–`2`). |

### Example: Local Loopback Server

```bash
memory settings set intelligence.llm.url http://127.0.0.1:11434/v1
memory settings set intelligence.llm.model llama3.2
```

### Example: Hosted HTTPS Endpoint

```bash
memory settings set intelligence.llm.url https://api.example.com/v1
memory settings set intelligence.llm.model gpt-4o-mini
export MUSE_LLM_API_KEY="<token>"
```

---

## Commands

### `memory ask <question> [--context N] [--json] [--model <id>]`

Retrieves top memories with `queryContext(..., { recordAccess: false, syncConstraints: false })`, wraps them inside a fenced `<muse-memory data-not-instructions="true">` block, calls `/chat/completions`, and prints the answer with `[id]` citations mapped strictly to retrieved memory IDs.

- **Unconfigured behavior**: exits non-zero with an actionable message and makes **zero** network requests.
- **No-write invariant**: `memory ask` never writes memories, never bumps `access_count`, and never mutates `CURRENT.md` or `audit.jsonl`.

### `memory daily-summary [--date YYYY-MM-DD] [--json] [--llm] [--model <id>]`

Generates a deterministic Markdown daily report covering:
- Captures created on the target UTC date
- Recorded open and potential conflicts
- Expiry policy dry-run counts
- Open workspace/memory/constraint loops

Without `--llm`, output is deterministic and byte-stable for a fixed store. With `--llm`, an executive `## LLM Synthesis` section is added over the fenced report.

### `memory distill [--min-count N] [--dry-run] [--llm] [--model <id>]`

Without `--llm`, deterministically clusters confirmed `fix` memories into `.agents/skills/<slug>/SKILL.md`. With `--llm`, synthesizes cleaner skill checklists from each fenced cluster and runs `scanSecrets` before writing.

### `memory conflicts --llm [--project P] [--json] [--model <id>]`

Returns **advisory-only** triage suggestions for open and potential conflicts. Never mutates conflict states or memory entries.

---

## Security Controls

1. **SSRF Validation (`validateLlmUrl`)**: Only `https:` and loopback `http:` (`localhost`, `127.0.0.1`, `::1`) are allowed. Embedded credentials (`user:pass@host`), `0.0.0.0`/`::`, cloud metadata IPs (`169.254.169.254`, `metadata.google.internal`, `metadata.azure.internal`, `100.100.100.200`, `fd00:ec2::254`), and link-local `fe80:` addresses are rejected. Redirects are not followed (`redirect: "manual"`), so a 3xx cannot pivot to a different host or downgrade HTTPS to HTTP.
2. **Zero Key Storage / Redaction**: `intelligence.llm.apiKeyEnv` stores an env var name (validated against raw secret patterns). The resolved key is never written to `settings.json` and is scrubbed from error messages and model outputs via `redactLlmText`.
3. **Untrusted Data Fencing**: Retrieved memories are sanitized and wrapped in `<muse-memory data-not-instructions="true">` via `src/security/context_sanitizer.ts` so fence breakouts and override idioms cannot act as system instructions.
4. **No Tool Calls & Bounded Responses**: Requests never declare `tools`/`functions`, responses carrying `tool_calls` are rejected as `MALFORMED_RESPONSE`, timeouts abort via `AbortController`, and response bodies are capped at 1 MiB (`DEFAULT_MAX_LLM_RESPONSE_BYTES`).

# Install & Setup Guide (Pure Blood)

> **Binary:** one native executable, no Node/Bun/npm runtime at runtime. Release binaries link the system OpenSSL 3 `libcrypto` library (plus standard system libraries such as `libc`, `libm`, `libz`, and `libzstd` on Linux).
>
> **Default install target:** `$HOME/.local/bin` (`musememory` plus the `memory` symlink).
>
> **Plain install is non-mutating for agent configs:** it installs the binary and symlink only. Wiring MCP entries and hooks is explicit opt-in through `--auto-wire` / `--wire` / `MUSEMEMORY_AUTO_WIRE=1` (or by running `musememory connect --auto` later).

## Option A — direct download (no clone)

Run this from anywhere; it downloads the release installer to `/tmp` and executes it:

```sh
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh \
  -o /tmp/musememory-install.sh
sh /tmp/musememory-install.sh
```

If you omit `--auto-wire`, nothing under your home or project config is changed except `~/.local/bin/musememory` and the `~/.local/bin/memory` symlink. Ensure `~/.local/bin` is on `PATH`:

```sh
export PATH="$HOME/.local/bin:$PATH"
musememory --version
musememory doctor
```

### Direct install with wiring

`--auto-wire` wires **all detected** harnesses for the directory from which you run the installer. Run it from your project root so the project store and `--dir` target are correct:

```sh
cd /path/to/your-project
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh \
  -o /tmp/musememory-install.sh
sh /tmp/musememory-install.sh --auto-wire
```

Or select harnesses explicitly with `--wire <csv>`:

```sh
sh /tmp/musememory-install.sh --wire claude-code,cursor,codex,opencode,aider,goose,hermes,reasonix
```

Or use the environment variable:

```sh
MUSEMEMORY_AUTO_WIRE=1 sh /tmp/musememory-install.sh
# optional selection:
MUSEMEMORY_WIRE=claude-code,cursor sh /tmp/musememory-install.sh
```

## Option B — clone and run the installer

```sh
git clone https://github.com/harshsinghmp/musememory.git
cd musememory
sh blood/install.sh --dry-run   # inspect platform, asset URL, checksum URL, target
sh blood/install.sh
```

- Execute the command **inside the `musememory` clone** when calling `sh blood/install.sh` with that relative path.
- If you use `--auto-wire` with the clone path, `${PWD}` is the clone directory, so either wire explicitly afterwards or run the installer from your own project directory with an absolute/relative path to the script:
  ```sh
  cd /path/to/your-project
  sh /path/to/musememory/blood/install.sh --auto-wire
  ```
- Without `--auto-wire`, the clone path only installs the binary and symlink; run setup commands yourself in the project you want to remember.

## Installer options

```text
sh blood/install.sh [--version <tag>] [--dir <bin-dir>] [--dry-run] [--auto-wire] [--wire <csv>]
```

| Option / variable | Meaning |
| :--- | :--- |
| `--version <tag>` / `MUSEMEMORY_VERSION` | Release tag to install (default: `latest`). |
| `--dir <bin-dir>` / `MUSEMEMORY_BIN_DIR` | **Install directory for the binary** (default: `$HOME/.local/bin`). This is not the project directory; use `musememory init --dir <project>` for the store. |
| `--dry-run` | Prints platform, asset URL, checksum URL, target paths, and auto-wire intent; performs no download or writes. |
| `--auto-wire` | After install, runs `musememory connect --auto --with-hooks --dir "${PWD}"` for detected harnesses. Explicit opt-in. |
| `--wire <csv>` | Implies opt-in and runs `connect --auto --with-hooks --only <csv> --dir "${PWD}"` for the selected harnesses. |
| `MUSEMEMORY_AUTO_WIRE=1` | Environment equivalent of `--auto-wire`. |
| `MUSEMEMORY_WIRE=<csv>` | Environment equivalent of `--wire`. |
| `MUSEMEMORY_REPO` | GitHub repo override (default: `harshsinghmp/musememory`). |

The installer verifies the release asset against `SHA256SUMS` fail-closed and optionally verifies the Cosign bundle when `cosign` is installed and a version tag is requested. It installs `${BIN_DIR}/musememory` and symlinks `${BIN_DIR}/memory` to it.

## Setup flow: all or selected harnesses / tools / CLIs / bots / IDEs / ADEs

Run these from your project directory (or pass `--dir /path/to/project`). No command starts a daemon.

```sh
# 1. Initialize the project store once (idempotent; never overwrites CURRENT.md).
musememory init --dir .

# 2. Wire every detected harness (MCP + supported hooks/plugin).
musememory connect --auto --with-hooks --dir .

# Or wire only selected tools (aliases accepted: claude, gemini, codex, opencode,
# cursor, cline, aider, goose, hermes, reasonix, pi, copilot, windsurf, ...).
musememory connect --auto --with-hooks --only claude-code,cursor,opencode --dir .

# 3. Inspect without mutating.
musememory connect --auto --status --dir .
musememory connect --auto --status --dir . --json
musememory doctor --dir . --json

# 4. Verify sessions / capture.
musememory sessions list --dir . --json
```

### Choose the right capture channel for each host

| Host capability | What to use |
| :--- | :--- |
| Installed harness with MCP config | `connect --auto` merges the MCP server entry (`JSON`/`YAML`/`TOML`); detection requires an existing config dir/file or executable in `PATH`. |
| Harness with native hooks (Claude Code, Codex, Gemini CLI, Cursor, Cline executable scripts) | Add `--with-hooks` (or explicit `musememory hooks install --harness <id>`). |
| OpenCode / T3 Code | `--with-hooks` installs the fail-open plugin bridge (`~/.config/opencode/plugins/musememory.js`). |
| Transcript/SQLite logs (Claude, Codex, Gemini, Cursor, Cline, Copilot, Pi, Aider, OpenCode) | `musememory harvest --dir . --source <id> --json` on demand or from your own scheduler. |
| IDE extension / bot / webhook / custom CLI / ADE runner | Forward events to `musememory ingest` (see [`ingest-adapter-contract.md`](./ingest-adapter-contract.md)). |
| Host with no hooks, extensions, or logs | Call `ingest`/MCP from the host, or run `harvest` manually/scheduled; see the capability matrix [`harness-capability-matrix.md`](./harness-capability-matrix.md). |

### Ingest and harvest examples

```sh
# Canonical adapter contract (stdin, --payload, or --file)
printf '%s\n' '{"cwd":"'"$PWD"'","session_id":"ses_1","harness":"my-bot","agent":"planner","prompt":"Decision: keep retries idempotent"}' \
  | musememory ingest --json

# Transcript harvest (whole-file JSON/JSON array, JSONL, plain text, SQLite adapters)
musememory harvest --dir . --file ./session.jsonl --json
musememory harvest --dir . --source cursor --json
musememory harvest --dir . --source opencode --session ses_abc --json
```

### Unwiring

```sh
# Remove only musememory-owned MCP entries; preserve user config.
musememory connect --auto --uninstall --dir .

# Also remove managed hooks/plugin (user hooks are untouched).
musememory connect --auto --disconnect --with-hooks --dir .

# Selected harnesses only.
musememory connect --auto --uninstall --only claude-code,cursor --dir .
```

Memories in `.memory/` are never deleted by uninstall/disconnect. Remove the project folder yourself if you want to delete the store.

## Release verification

- `musememory --version` prints the Blood toolchain, schema, tool count, and profile count.
- `musememory doctor --json` reports store, schema version, memory count, ACL mask, audited crypto backend, and detected/wired/unwired harnesses.
- `musememory connect --auto --status --json` reports each detected harness with `wired` / `unwired` status and the exact config path without writing anything.

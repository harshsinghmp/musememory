# musememory Project Selector Widget (T-512 Phase 2)

Lightweight Tauri 2 tray/popover desktop widget for inspecting local `musememory` workspaces and launching Web Observability Studio on demand.

## Guarantees

- **Zero resident daemon**: The widget launches Studio on demand only when you click **Open Studio**, and terminates the child process when you click **Stop**, **Quit**, or exit the app.
- **No auto-start**: Does not install login items, systemd units, or background services.
- **No direct `.memory/` writes**: Read-only listing reads `~/.config/musememory/projects.json` (respecting `MUSE_PROJECTS_REGISTRY` and `XDG_CONFIG_HOME`), detects Blood-native `memory.blood.db` or legacy `memory.db`, and reads `memoryCount` via `musememory doctor <memory_dir> --json` (falling back to `.yaml`/`.yml` file counts inside `memories/` without following symlinks). Adding a folder updates `projects.json` atomically without relying on legacy CLI subcommands.
- **Loopback only**: No remote network calls; only communicates with the local `http://localhost:<port>` Studio server it spawned.
- **Tray fallback**: If system tray / AppIndicator registration fails (e.g. minimal window manager without StatusNotifierWatcher), the main window opens automatically so the widget stays usable.

## CLI Resolution

The widget resolves the CLI executable in order:

1. `MUSE_BIN` environment variable (explicit file path or binary name on `PATH`)
2. `musememory` on `PATH`
3. `memory` on `PATH`

If none is found, the UI displays an actionable error banner explaining how to install the CLI or set `MUSE_BIN`.

## Linux System Dependencies (Ubuntu / Debian)

```bash
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  patchelf
```

## Build, Test & Run

From the repository root (uses `cargo` directly; not part of Bun npm workspaces):

```bash
# Run Rust unit tests (registry parsing, symlink guard, ANSI URL extraction, CLI resolution)
cargo test --manifest-path apps/widget/src-tauri/Cargo.toml

# Build optimized release binary
cargo build --release --manifest-path apps/widget/src-tauri/Cargo.toml

# Run the widget GUI (pass --window to show the window immediately on startup)
./apps/widget/src-tauri/target/release/muse-widget --window
```

## Linux Self-Test & QA Oracle

Run the automated Linux QA script (builds release, sets up a temporary `XDG_CONFIG_HOME` with a `ready` project and a `missing` project, runs `--self-test` under `xvfb-run` when `DISPLAY` is unset, verifies HTTP 200 + zero orphan processes, and reports binary size and startup timings):

```bash
bash apps/widget/scripts/qa-linux.sh
```

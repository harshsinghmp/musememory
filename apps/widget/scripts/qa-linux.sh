#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WIDGET_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$WIDGET_DIR/../.." && pwd)"
MANIFEST="$WIDGET_DIR/src-tauri/Cargo.toml"
BIN="$WIDGET_DIR/src-tauri/target/release/muse-widget"

export PATH="$HOME/.cargo/bin:$HOME/.blood/bin:$PATH"

if ! command -v cargo >/dev/null 2>&1; then
  echo "Error: cargo not found on PATH (checked \$HOME/.cargo/bin as well)." >&2
  exit 1
fi

BLOOD_BIN="${BLOOD_BIN:-$(command -v blood || true)}"
if [ -z "$BLOOD_BIN" ]; then
  echo "Error: blood toolchain not found (install Blood 0.0.30 or set BLOOD_BIN)." >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "Error: python3 is required for the widget QA report checks." >&2
  exit 1
fi

echo "[qa-linux] Building release widget binary..."
cargo build --release --manifest-path "$MANIFEST"

if [ ! -x "$BIN" ]; then
  echo "Error: Release binary not found at $BIN" >&2
  exit 1
fi

QA_TMP="$(mktemp -d)"
cleanup() {
  if [ -d "$QA_TMP" ]; then
    pkill -f "studio --dir $QA_TMP" >/dev/null 2>&1 || true
    rm -rf "$QA_TMP"
  fi
}
trap cleanup EXIT

mkdir -p "$QA_TMP/bin" "$QA_TMP/xdg/musememory" "$QA_TMP/ready-proj" "$QA_TMP/missing-proj"

echo "[qa-linux] Building native Pure Blood musememory binary..."
(cd "$REPO_ROOT/blood" && "$BLOOD_BIN" build --release -o "$QA_TMP/bin/musememory" packages/cli) >/dev/null
chmod +x "$QA_TMP/bin/musememory"

"$QA_TMP/bin/musememory" init --dir "$QA_TMP/ready-proj" --json >/dev/null
"$QA_TMP/bin/musememory" memory capture --dir "$QA_TMP/ready-proj" \
  --title "QA Smoke Entry" \
  --content "Read-only widget QA memory fixture" >/dev/null

cat > "$QA_TMP/xdg/musememory/projects.json" <<JSON
{
  "version": 1,
  "projects": [
    {
      "name": "ready-proj",
      "path": "$QA_TMP/ready-proj",
      "memoryDir": "$QA_TMP/ready-proj/.memory",
      "scope": "project",
      "addedAt": "2026-12-06T00:00:00.000Z"
    },
    {
      "name": "missing-proj",
      "path": "$QA_TMP/missing-proj",
      "memoryDir": "$QA_TMP/missing-proj/.memory",
      "scope": "project",
      "addedAt": "2026-12-06T00:00:00.000Z"
    }
  ]
}
JSON

export XDG_CONFIG_HOME="$QA_TMP/xdg"
export MUSE_BIN="$QA_TMP/bin/musememory"
unset MUSE_PROJECTS_REGISTRY || true

run_with_display() {
  if [ -n "${DISPLAY:-}" ]; then
    "$@"
  elif command -v xvfb-run >/dev/null 2>&1; then
    xvfb-run -a "$@"
  else
    "$@"
  fi
}

BIN_BYTES="$(stat -c%s "$BIN")"
BIN_MIB="$(awk "BEGIN { printf \"%.2f\", $BIN_BYTES / 1048576 }")"

START_NS="$(date +%s%N)"
"$BIN" --version >/dev/null
END_NS="$(date +%s%N)"
CLI_STARTUP_MS="$(( (END_NS - START_NS) / 1000000 ))"

echo "[qa-linux] Running --self-test with temp XDG_CONFIG_HOME..."
set +e
SELF_TEST_JSON="$(run_with_display "$BIN" --self-test)"
SELF_TEST_EXIT=$?
set -e
echo "$SELF_TEST_JSON"
if [ "$SELF_TEST_EXIT" -ne 0 ]; then
  echo "Error: --self-test exited with code $SELF_TEST_EXIT" >&2
  exit "$SELF_TEST_EXIT"
fi

python3 - "$SELF_TEST_JSON" <<'PY'
import json
import os
import sys

report = json.loads(sys.argv[1])
if not report.get("ok"):
    print("Self-test failed:", report.get("error") or "unknown error", file=sys.stderr)
    sys.exit(1)
if report.get("readyCount") != 1 or report.get("missingCount") != 1:
    print("Unexpected project counts:", report.get("readyCount"), report.get("missingCount"), file=sys.stderr)
    sys.exit(1)
if report.get("httpStatus") != 200:
    print("Expected HTTP 200, got:", report.get("httpStatus"), file=sys.stderr)
    sys.exit(1)
if not report.get("childCleanedUp") or not report.get("childPid"):
    print("Child cleanup check failed:", report, file=sys.stderr)
    sys.exit(1)
pid = report["childPid"]
try:
    os.kill(pid, 0)
    print("Orphan studio process still alive:", pid, file=sys.stderr)
    sys.exit(1)
except ProcessLookupError:
    pass
except PermissionError:
    pass
print(json.dumps({
    "verified": True,
    "startupMs": report.get("startupMs"),
    "selfTestElapsedMs": report.get("elapsedMs"),
    "studioUrl": report.get("studioUrl"),
    "childPid": pid,
    "childCleanedUp": report.get("childCleanedUp"),
}))
PY

if pgrep -f "studio --dir $QA_TMP" >/dev/null 2>&1; then
  echo "Error: Found orphan studio process for $QA_TMP" >&2
  exit 1
fi

SIZE_STATUS="PASS (< 10 MB)"
if [ "$BIN_BYTES" -ge 10485760 ]; then
  SIZE_STATUS="MISS (>= 10 MB target)"
fi

STARTUP_STATUS="PASS (< 150 ms)"
if [ "$CLI_STARTUP_MS" -ge 150 ]; then
  STARTUP_STATUS="MISS (>= 150 ms target)"
fi

echo ""
echo "=== Linux Widget QA Summary ==="
echo "Binary path       : $BIN"
echo "Binary size       : $BIN_BYTES bytes ($BIN_MIB MiB) -> $SIZE_STATUS"
echo "CLI startup (--V) : ${CLI_STARTUP_MS} ms -> $STARTUP_STATUS"
echo "Orphan processes  : 0"

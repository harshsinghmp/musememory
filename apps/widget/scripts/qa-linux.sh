#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WIDGET_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$WIDGET_DIR/../.." && pwd)"
MANIFEST="$WIDGET_DIR/src-tauri/Cargo.toml"
BIN="$WIDGET_DIR/src-tauri/target/release/muse-widget"

export PATH="$HOME/.cargo/bin:$PATH"

if ! command -v cargo >/dev/null 2>&1; then
  echo "Error: cargo not found on PATH (checked \$HOME/.cargo/bin as well)." >&2
  exit 1
fi

echo "[qa-linux] Building release widget binary..."
cargo build --release --manifest-path "$MANIFEST"

if [ ! -x "$BIN" ]; then
  echo "Error: Release binary not found at $BIN" >&2
  exit 1
fi

echo "[qa-linux] Building musememory CLI bundle (dist/index.js)..."
(cd "$REPO_ROOT" && bun run build >/dev/null)

QA_TMP="$(mktemp -d)"
cleanup() {
  if [ -d "$QA_TMP" ]; then
    # Kill any stray studio child matching this temp QA root if one somehow survived
    pkill -f "studio --dir $QA_TMP" >/dev/null 2>&1 || true
    rm -rf "$QA_TMP"
  fi
}
trap cleanup EXIT

mkdir -p "$QA_TMP/bin" "$QA_TMP/xdg/musememory" "$QA_TMP/ready-proj/.memory/memories" "$QA_TMP/missing-proj"

cat > "$QA_TMP/ready-proj/.memory/memories/m_qa_1.yaml" <<'YAML'
id: m_qa_1
type: discovery
title: QA Smoke Entry
content: Read-only widget QA memory fixture
project: ready-proj
status: confirmed
created_at: "2026-12-06T00:00:00.000Z"
updated_at: "2026-12-06T00:00:00.000Z"
YAML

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

cat > "$QA_TMP/bin/musememory" <<SHIM
#!/usr/bin/env bash
exec bun "$REPO_ROOT/dist/index.js" "\$@"
SHIM
chmod +x "$QA_TMP/bin/musememory"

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

# Validate self-test JSON + verify no orphan processes
bun -e '
const fs = require("node:fs");
const report = JSON.parse(process.argv[1]);
if (!report.ok) {
  console.error("Self-test failed:", report.error || "unknown error");
  process.exit(1);
}
if (report.readyCount !== 1 || report.missingCount !== 1) {
  console.error("Unexpected project counts:", report.readyCount, report.missingCount);
  process.exit(1);
}
if (report.httpStatus !== 200) {
  console.error("Expected HTTP 200, got:", report.httpStatus);
  process.exit(1);
}
if (!report.childCleanedUp || !report.childPid) {
  console.error("Child cleanup check failed:", report);
  process.exit(1);
}
try {
  process.kill(report.childPid, 0);
  console.error("Orphan studio process still alive:", report.childPid);
  process.exit(1);
} catch (err) {
  if (err && err.code !== "ESRCH") {
    console.error("Unexpected kill(0) error:", err);
    process.exit(1);
  }
}
console.log(JSON.stringify({
  verified: true,
  startupMs: report.startupMs,
  selfTestElapsedMs: report.elapsedMs,
  studioUrl: report.studioUrl,
  childPid: report.childPid,
  childCleanedUp: report.childCleanedUp
}));
' "$SELF_TEST_JSON"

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

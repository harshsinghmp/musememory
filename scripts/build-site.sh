#!/usr/bin/env bash
# Build the Pure Blood static site and copy the self-hosted fonts into it.
# Usage: bash scripts/build-site.sh [out-dir]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$ROOT/release-site}"
BLOOD_BIN="${BLOOD_BIN:-$(command -v blood || true)}"
if [[ -z "$BLOOD_BIN" && -x "$HOME/.blood/bin/blood" ]]; then
  BLOOD_BIN="$HOME/.blood/bin/blood"
fi
if [[ -z "$BLOOD_BIN" ]]; then
  echo "error: blood toolchain not found (install Blood 0.0.30 or set BLOOD_BIN)" >&2
  exit 1
fi

TMP_BIN="${TMPDIR:-/tmp}/musememory-blood-site"
(cd "$ROOT/blood" && "$BLOOD_BIN" build --release -o "$TMP_BIN" packages/cli)
"$TMP_BIN" site build --out "$OUT"
mkdir -p "$OUT/fonts"
cp "$ROOT/assets/fonts/public-sans-var.woff2" \
   "$ROOT/assets/fonts/stix-two-text-400.woff2" \
   "$ROOT/assets/fonts/space-mono-400.woff2" \
   "$ROOT/assets/fonts/space-mono-700.woff2" \
   "$OUT/fonts/"
cp "$ROOT/assets/brand/og.png" \
   "$ROOT/assets/brand/twitter-card.png" \
   "$ROOT/assets/brand/favicon.svg" \
   "$ROOT/assets/brand/apple-touch-icon.png" \
   "$ROOT/assets/brand/icon-192.png" \
   "$ROOT/assets/brand/icon-512.png" \
   "$OUT/"
echo "Built Pure Blood site at $OUT"

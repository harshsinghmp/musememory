#!/bin/sh
# musememory Pure Blood native binary installer (Option A: no JS runtime).
# Zero Node, zero Bun, zero npm required; release binaries link system OpenSSL 3 libcrypto.
#
# Usage:
#   sh blood/install.sh [--version <tag>] [--dir <bin-dir>] [--dry-run] [--auto-wire] [--wire <csv>]
#
# Environment:
#   MUSEMEMORY_VERSION   Release tag to install (default: latest)
#   MUSEMEMORY_BIN_DIR   Install directory (default: $HOME/.local/bin)
#   MUSEMEMORY_REPO      GitHub repo (default: harshsinghmp/musememory)
#   MUSEMEMORY_AUTO_WIRE 1 = wire MCP + hooks into detected harnesses after install
#   MUSEMEMORY_WIRE      optional comma-separated harness selection (implies --auto-wire)

set -eu

REPO="${MUSEMEMORY_REPO:-harshsinghmp/musememory}"
VERSION="${MUSEMEMORY_VERSION:-latest}"
BIN_DIR="${MUSEMEMORY_BIN_DIR:-${HOME}/.local/bin}"
DRY_RUN=0
AUTO_WIRE="${MUSEMEMORY_AUTO_WIRE:-0}"
WIRE_LIST="${MUSEMEMORY_WIRE:-}"
if [ -n "$WIRE_LIST" ]; then
    AUTO_WIRE=1
fi

while [ "$#" -gt 0 ]; do
    case "$1" in
        --version)
            VERSION="$2"
            shift 2
            ;;
        --dir)
            BIN_DIR="$2"
            shift 2
            ;;
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        --auto-wire)
            AUTO_WIRE=1
            shift
            ;;
        --wire)
            if [ "$#" -lt 2 ]; then
                echo "error: --wire requires a comma-separated harness list" >&2
                exit 1
            fi
            WIRE_LIST="$2"
            AUTO_WIRE=1
            shift 2
            ;;
        -h|--help)
            echo "Usage: install.sh [--version <tag>] [--dir <bin-dir>] [--dry-run] [--auto-wire] [--wire <csv>]"
            exit 0
            ;;
        *)
            echo "error: unknown option '$1'" >&2
            exit 1
            ;;
    esac
done

OS_RAW="$(uname -s)"
ARCH_RAW="$(uname -m)"

case "$OS_RAW" in
    Linux) OS="linux" ;;
    Darwin) OS="darwin" ;;
    MINGW*|MSYS*|CYGWIN*)
        echo "error: native Windows Blood builds are still experimental; install inside WSL2 (Linux)." >&2
        exit 1
        ;;
    *)
        echo "error: unsupported OS '$OS_RAW'" >&2
        exit 1
        ;;
esac

case "$ARCH_RAW" in
    x86_64|amd64) ARCH="x64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *)
        echo "error: unsupported architecture '$ARCH_RAW'" >&2
        exit 1
        ;;
esac

ASSET="musememory-${OS}-${ARCH}"
if [ "$VERSION" = "latest" ]; then
    BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
    BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
fi

ASSET_URL="${BASE_URL}/${ASSET}"
SUMS_URL="${BASE_URL}/SHA256SUMS"

if [ "$DRY_RUN" -eq 1 ]; then
    echo "musememory install --dry-run (Option A: native binary, no Node/Bun runtime)"
    echo "  platform: ${OS}-${ARCH}"
    echo "  asset:    ${ASSET_URL}"
    echo "  checksum: ${SUMS_URL}"
    echo "  target:   ${BIN_DIR}/musememory (symlink: ${BIN_DIR}/memory)"
    if [ "$AUTO_WIRE" = "1" ]; then
        if [ -n "$WIRE_LIST" ]; then
            echo "  auto-wire: would wire MCP + hooks for selected harnesses (${WIRE_LIST}) in ${PWD}"
        else
            echo "  auto-wire: would wire MCP + hooks into detected harnesses for ${PWD}"
        fi
    fi
    exit 0
fi

fetch() {
    url="$1"
    out="$2"
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL "$url" -o "$out"
    elif command -v wget >/dev/null 2>&1; then
        wget -qO "$out" "$url"
    else
        echo "error: curl or wget is required to download release assets" >&2
        exit 1
    fi
}

sha256_file() {
    file="$1"
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$file" | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$file" | awk '{print $1}'
    else
        echo "error: sha256sum or shasum is required for checksum verification" >&2
        exit 1
    fi
}

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/musememory-install-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading ${ASSET} from ${BASE_URL}..."
fetch "$ASSET_URL" "${TMP_DIR}/${ASSET}"
fetch "$SUMS_URL" "${TMP_DIR}/SHA256SUMS"

EXPECTED="$(awk -v name="$ASSET" '$2 == name || $2 == ("*" name) {print $1; exit}' "${TMP_DIR}/SHA256SUMS")"
if [ -z "$EXPECTED" ]; then
    echo "error: checksum entry for '${ASSET}' missing from SHA256SUMS (aborting fail-closed)" >&2
    exit 1
fi

ACTUAL="$(sha256_file "${TMP_DIR}/${ASSET}")"
if [ "$EXPECTED" != "$ACTUAL" ]; then
    echo "error: SHA-256 mismatch for ${ASSET} (expected ${EXPECTED}, got ${ACTUAL})" >&2
    exit 1
fi

if command -v cosign >/dev/null 2>&1 && [ "$VERSION" != "latest" ]; then
    if fetch "${SUMS_URL}.bundle" "${TMP_DIR}/SHA256SUMS.bundle" 2>/dev/null; then
        cosign verify-blob --bundle "${TMP_DIR}/SHA256SUMS.bundle" \
            --certificate-identity-regexp "^https://github.com/${REPO}/.github/workflows/blood-release.yml@refs/tags/${VERSION}$" \
            --certificate-oidc-issuer https://token.actions.githubusercontent.com \
            "${TMP_DIR}/SHA256SUMS"
        echo "Cosign signature verified."
    fi
fi

mkdir -p "$BIN_DIR"
chmod 0755 "${TMP_DIR}/${ASSET}"
mv -f "${TMP_DIR}/${ASSET}" "${BIN_DIR}/musememory"
ln -sf "${BIN_DIR}/musememory" "${BIN_DIR}/memory"

echo "Installed musememory (${OS}-${ARCH}) to ${BIN_DIR}/musememory"
echo "Symlinked ${BIN_DIR}/memory -> ${BIN_DIR}/musememory"
if [ "$AUTO_WIRE" = "1" ]; then
    if [ -n "$WIRE_LIST" ]; then
        echo "Auto-wiring MCP + hooks for selected harnesses (${WIRE_LIST}) in ${PWD} (explicit opt-in)..."
        if ! "${BIN_DIR}/musememory" connect --auto --with-hooks --only "${WIRE_LIST}" --dir "${PWD}"; then
            echo "warning: auto-wire reported one or more harness errors; run 'musememory connect --auto --status --dir "${PWD}"' to review" >&2
        fi
    else
        echo "Auto-wiring MCP + hooks into detected harnesses for ${PWD} (explicit --auto-wire opt-in)..."
        if ! "${BIN_DIR}/musememory" connect --auto --with-hooks --dir "${PWD}"; then
            echo "warning: auto-wire reported one or more harness errors; run 'musememory connect --auto --status --dir "${PWD}"' to review" >&2
        fi
    fi
fi
echo "Next: run 'musememory doctor' and, if upgrading from TS/Bun v3.x, 'musememory upgrade --dry-run'"

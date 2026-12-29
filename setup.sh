#!/usr/bin/env bash
# Build the local FeatureScript checker and CadQuery environment for this checkout.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FSCRIPT_REPO="https://github.com/yepher/feature-script-parser.git"
# Pinned to main as of 2026-09-23 (adds link to manual).
FSCRIPT_COMMIT="b25068ad0752fd3c627cb72808e62aa2a670373b"
BIN_DIR="$ROOT/fs-checker/bin"
BIN_PATH="$BIN_DIR/fscript"

need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required tool: $1" >&2
    exit 1
  fi
}

need git
need cargo
need python3

TMP="$(mktemp -d)"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

echo "Building fscript from ${FSCRIPT_REPO} @ ${FSCRIPT_COMMIT}"
git clone --quiet "$FSCRIPT_REPO" "$TMP/feature-script-parser"
git -C "$TMP/feature-script-parser" checkout --quiet "$FSCRIPT_COMMIT"
cargo build --release --manifest-path "$TMP/feature-script-parser/Cargo.toml" --bin fscript
mkdir -p "$BIN_DIR"
cp "$TMP/feature-script-parser/target/release/fscript" "$BIN_PATH"
chmod +x "$BIN_PATH"

echo "Creating CadQuery venv at $ROOT/venv"
python3 -m venv "$ROOT/venv"
"$ROOT/venv/bin/pip" install --upgrade pip
"$ROOT/venv/bin/pip" install "cadquery==2.8.0"

echo "Setup complete."
echo "  fscript: $BIN_PATH"
echo "  python:  $ROOT/venv/bin/python"

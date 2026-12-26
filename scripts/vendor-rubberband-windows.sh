#!/usr/bin/env bash
# scripts/vendor-rubberband-windows.sh
#
# The Windows twin of vendor-rubberband.sh: puts Rubber Band's official prebuilt Windows CLI
# (rubberband.exe + the sndfile.dll it needs, GPL like the macOS copy, run as a separate process)
# under resources/rubberband/bin, where rubberband.ts's findRubberband() looks in a packaged
# build. Run by windows-build.yml before packaging. The zip is pinned by sha256.
set -euo pipefail

URL="https://breakfastquay.com/files/releases/rubberband-4.0.0-gpl-executable-windows.zip"
SHA256="f2d47fc64dbb42f6cc62edf7933ac4fa89d8f0ef8b9cf97b6afc263a7fe05644"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN_DIR="$REPO_ROOT/resources/rubberband/bin"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

curl -fsSL "$URL" -o "$TMP/rb.zip"
echo "$SHA256  $TMP/rb.zip" | sha256sum -c -
# Git Bash on the Windows runners has no unzip; Python does.
if command -v unzip >/dev/null; then unzip -q "$TMP/rb.zip" -d "$TMP"; else python -m zipfile -e "$TMP/rb.zip" "$TMP"; fi
SRC="$TMP/rubberband-4.0.0-gpl-executable-windows"

rm -rf "$REPO_ROOT/resources/rubberband"
mkdir -p "$BIN_DIR"
cp "$SRC/rubberband.exe" "$SRC/sndfile.dll" "$SRC/COPYING.txt" "$BIN_DIR/"
echo "vendor-rubberband-windows: wrote $BIN_DIR"

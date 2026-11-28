#!/usr/bin/env bash
# One-shot: vendor -> icons -> audit -> build .dmg  (native arch; pass "universal" for Intel+Apple Silicon)
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/vendor.sh
[ -f src-tauri/icons/icon.icns ] || npx --no-install tauri icon src-tauri/app-icon.png
if [ "${SKIP_AUDIT:-0}" != "1" ]; then ./scripts/audit.sh; fi
ARGS=(--bundles dmg)
if [ "${1:-}" = "universal" ]; then
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
  ARGS+=(--target universal-apple-darwin)
fi
( cd src-tauri && cargo test )
npx --no-install tauri build "${ARGS[@]}"
echo; echo "DMG:"; find src-tauri/target -name '*.dmg' -print
shasum -a 256 $(find src-tauri/target -name '*.dmg') | tee dist-SHA256.txt

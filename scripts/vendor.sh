#!/usr/bin/env bash
# Installs pinned npm deps WITHOUT lifecycle scripts, audits them, and copies the
# three xterm files into src/vendor. The app loads nothing from node_modules at runtime.
set -euo pipefail
cd "$(dirname "$0")/.."
npm install --ignore-scripts --no-fund
npm audit --omit=dev --audit-level=moderate
npm audit signatures || echo "WARN: could not verify registry signatures"
mkdir -p src/vendor
cp node_modules/@xterm/xterm/lib/xterm.js        src/vendor/xterm.js
cp node_modules/@xterm/xterm/css/xterm.css       src/vendor/xterm.css
cp node_modules/@xterm/addon-fit/lib/addon-fit.js src/vendor/addon-fit.js
cp node_modules/@xterm/xterm/LICENSE             src/vendor/LICENSE-xterm.txt 2>/dev/null || echo "WARN: xterm LICENSE not found in package"
( cd src/vendor && shasum -a 256 xterm.js xterm.css addon-fit.js > SHA256SUMS && cat SHA256SUMS )
echo "Vendored OK. Commit package-lock.json and src/vendor/SHA256SUMS."

#!/usr/bin/env bash
# Dependency security gate. Run before every release. Non-zero exit = do not ship.
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== npm audit (build tooling + xterm) =="
npm audit --audit-level=moderate
echo "== verify vendored files match SHA256SUMS =="
( cd src/vendor && shasum -a 256 -c SHA256SUMS )
cd src-tauri
[ -f Cargo.lock ] || cargo generate-lockfile
echo "== cargo audit (RustSec advisories, macOS targets only) =="
cargo audit --target-os macos   # fails on vulnerabilities; warnings are printed
echo "== cargo deny (no HTTP/TLS/k8s/AWS client crates; registry allow-list) =="
cargo deny --manifest-path Cargo.toml check bans sources advisories
echo "== direct dependencies =="
cargo tree --depth 1
echo "AUDIT PASSED"

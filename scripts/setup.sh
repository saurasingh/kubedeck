#!/usr/bin/env bash
# Checks / installs prerequisites on macOS. Safe to re-run.
set -euo pipefail
need() { command -v "$1" >/dev/null 2>&1; }
xcode-select -p >/dev/null 2>&1 || { echo "Install Xcode CLT first: xcode-select --install"; exit 1; }
need brew || { echo "Install Homebrew first: https://brew.sh"; exit 1; }
need node    || brew install node
need kubectl || brew install kubectl
need aws     || brew install awscli
if ! need cargo; then
  echo "Installing Rust via Homebrew rustup..."; brew install rustup; rustup-init -y --profile minimal
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi
need cargo-audit || cargo install cargo-audit --locked
need cargo-deny  || cargo install cargo-deny  --locked
echo "OK: node $(node -v), $(cargo -V), $(kubectl version --client 2>/dev/null | head -1)"

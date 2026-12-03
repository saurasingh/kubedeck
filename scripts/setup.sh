#!/usr/bin/env bash
# Checks / installs prerequisites on macOS. Safe to re-run.
set -euo pipefail
need() { command -v "$1" >/dev/null 2>&1; }
xcode-select -p >/dev/null 2>&1 || { echo "Install Xcode CLT first: xcode-select --install"; exit 1; }
need brew || { echo "Install Homebrew first: https://brew.sh"; exit 1; }
need node    || brew install node
need kubectl || brew install kubectl
need aws     || brew install awscli
RUSTUP_BIN="$(brew --prefix rustup 2>/dev/null || echo /opt/homebrew/opt/rustup)/bin"
if ! need cargo && [ ! -x "$RUSTUP_BIN/cargo" ]; then
  echo "Installing Rust toolchain via Homebrew rustup..."
  brew list rustup >/dev/null 2>&1 || brew install rustup
fi
if [ -x "$RUSTUP_BIN/rustup" ]; then
  export PATH="$RUSTUP_BIN:$HOME/.cargo/bin:$PATH"
  rustup show active-toolchain >/dev/null 2>&1 || rustup default stable
  if ! grep -qs "opt/rustup/bin" "$HOME/.zshrc"; then
    echo "export PATH=\"$RUSTUP_BIN:\$HOME/.cargo/bin:\$PATH\"" >> "$HOME/.zshrc"
    echo "Added rustup to PATH in ~/.zshrc (open a new terminal afterwards)."
  fi
fi
export PATH="$HOME/.cargo/bin:$PATH"
need cargo-audit || cargo install cargo-audit --locked
need cargo-deny  || cargo install cargo-deny  --locked
echo "OK: node $(node -v), $(cargo -V), $(kubectl version --client 2>/dev/null | head -1)"

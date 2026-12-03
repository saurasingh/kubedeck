# Contributing to KubeDeck

Thanks for helping! KubeDeck is a local-only Kubernetes desktop client for macOS. Because it handles access to production clusters, **security and simplicity come before features**.

## Ground rules (please read)

These are the project's design rules. Pull requests that break them will not be merged:

1. **No credentials in the app.** Authentication stays with the user's own `kubectl` and cloud CLIs. Never read `~/.aws`, kubeconfig secrets, tokens or keys in app code.
2. **No network code in the app.** No HTTP clients, cloud SDKs or Kubernetes client libraries (`reqwest`, `hyper`, `kube`, `aws-*`, ...). `deny.toml` enforces this. Cost data comes from your local CLIs or from in-cluster tools read through `kubectl`.
3. **No shell.** Spawn processes with argument arrays only. Validate every value that reaches a command line (see the `check_*` functions in `src-tauri/src/main.rs`).
4. **Keep dependencies tiny.** Every new crate or npm package needs a clear justification in the PR. Prefer the standard library.
5. **Render cluster data as text.** Use `textContent` / the `h()` helper. Never `innerHTML`.
6. **Read-only by default.** Anything that changes a cluster must go through the Rust backend's `ensure_writable` check and ask for confirmation in the UI.
7. **No telemetry, no auto-update.**

## Getting started

```bash
git clone https://github.com/saurasingh/kubedeck.git && cd kubedeck
bash scripts/setup.sh            # Homebrew, node, kubectl, Rust, cargo-audit, cargo-deny
bash scripts/vendor.sh           # installs pinned xterm files into src/vendor
npx tauri icon src-tauri/app-icon.png   # only if src-tauri/icons is missing
npx tauri dev                    # run the app (right-click > Inspect Element for the console)
```

Project layout is described in the [README](README.md#project-layout).

## Before you open a pull request

Run all of these locally. CI runs the same checks:

```bash
npm test                          # UI logic tests (Node's built-in test runner)
for f in src/*.js; do node --check "$f"; done
(cd src-tauri && cargo test)      # Rust unit tests
bash scripts/audit.sh             # npm audit, vendored-file checksums, cargo audit, cargo deny
```

- Add or update **tests** for logic you change (`tests/` for UI logic, `#[cfg(test)]` modules in Rust for validators and policy code).
- Update the **README** and **SECURITY.md** if behaviour, supported platforms or the security model changes.
- Keep changes focused. One feature or fix per PR.
- Do not commit `node_modules/`, `src-tauri/target/`, build outputs, `.DS_Store` or anything containing kubeconfigs, tokens or internal hostnames.

### Dependencies

- Commit `Cargo.lock` and `package-lock.json` changes together with the dependency change.
- If `scripts/audit.sh` fails, do not merge. Update or replace the dependency.
- Never add npm packages with install scripts; `.npmrc` sets `ignore-scripts=true` on purpose.

### Adding support for another cloud login plugin

Kubeconfig exec plugins are allow-listed in `check_exec` (`src-tauri/src/main.rs`). A new plugin needs: the exact command name, the allowed sub-command and flags (use `check_cli`), any environment variables it needs, a unit test that proves unrelated sub-commands are rejected, and a row in the README's platform table.

## Commit and PR style

- Short imperative commit subjects ("Add AKS node pool detection").
- Describe *why* in the PR, include screenshots for UI changes, and say which cluster types you tested on.
- By submitting a contribution you agree it is licensed under the project's [Apache-2.0 license](LICENSE) (section 5 of the license).

## Reporting bugs and security issues

- Bugs and ideas: open a GitHub issue using the templates.
- **Security vulnerabilities: do not open a public issue.** See [SECURITY.md](SECURITY.md#reporting-a-vulnerability).

## Code of conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).

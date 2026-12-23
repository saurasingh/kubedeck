# Changelog

All notable changes are documented here. Format based on [Keep a Changelog](https://keepachangelog.com/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

## [0.5.0]
### Added
- Smart terminal: a "⎈ Terminal" button on every cluster card and in the topbar opens your own login shell (zsh or bash, with your usual rc files) in which `kubectl`, `helm` and `k9s` are pinned to that cluster and namespace. Several tabs on different clusters can run side by side.
  - A per-tab overlay kubeconfig holds only the context and namespace. No credentials are copied and your kubeconfig is never written to.
  - The current context and namespace show in a status line and the tab title, and production contexts are highlighted in red.
  - `k` is an alias for `kubectl`.
  - Read-only mode blocks cluster-changing `kubectl` and `helm` commands and opens `k9s` with `--readonly`. Flipping the switch applies immediately in open tabs.

### Security
- `serde_json` 1.0.157 fixes RUSTSEC-2026-0649, RUSTSEC-2026-0650 (stack overflow on untrusted input) and RUSTSEC-2026-0659.

### Changed
- Dependency updates: tauri 2.13.1, tauri-build 2.8.1, serde 1.0.230, @tauri-apps/cli 2.13.1, @xterm/xterm 6.0.0, @xterm/addon-fit 0.11.0.
- CI: actions/checkout v7, actions/setup-node v7, github/codeql-action v4, gitleaks-action v3, scorecard-action 2.6.0.

## [0.4.0]
### Added
- Metrics: in-memory CPU/memory time-series bar graphs for the cluster Overview, Node metrics and Pod metrics pages; pods-running-vs-max capacity gauges; per-pod and per-node history in the details drawer.
- Multi-cloud support: allow-listed login plugins for AKS (`kubelogin`), GKE, DOKS (`doctl`), OKE (`oci`) and OIDC; platform auto-detection.
- Cost: OpenCost / Kubecost via the kubectl API-server proxy, rate-card pricing for any provider, AWS billed cost (Cost Explorer) and node estimate, per-namespace allocation.
- Optimizer: balance score, hot nodes, concentrated workloads, missing requests, right-sizing, OOM risk, consolidation advice.
- Open-source project files: Apache-2.0 license, contributing guide, code of conduct, issue/PR templates, CI, release and security workflows.

## [0.1.0]
### Added
- Initial release: cluster catalog, resource browser, YAML edit/apply, logs, shell, port-forward, read-only mode, AWS EKS support through the local aws CLI.

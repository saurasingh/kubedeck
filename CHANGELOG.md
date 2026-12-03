# Changelog

All notable changes are documented here. Format based on [Keep a Changelog](https://keepachangelog.com/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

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

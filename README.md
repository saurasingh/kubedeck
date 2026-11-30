# KubeDeck

A local-only desktop client for Kubernetes (EKS and any other cluster), built with Tauri 2.
Inspired by the workflow of Lens: cluster catalog, workload browser, logs, shell, port-forward, metrics.

## Features (v1)
- **Cluster catalog** – reads `~/.kube/config` plus any extra files/folders you add; pin favourites; one click connect.
- **Overview** – node readiness, pod status breakdown, node CPU/memory (metrics-server), recent warning events.
- **Browser** for Nodes, Namespaces, Events, Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, CronJobs, HPAs, Services, Ingresses, ConfigMaps, Secrets, PVC/PV, **Helm releases**, and **CRDs → any custom resource**. Namespace picker, filter, sortable columns, 5 s auto-refresh.
- **Details drawer** – YAML view/edit + apply, describe, delete, scale, rolling restart, cordon/uncordon, secret reveal (explicit click).
- **Logs** – single pod or whole Deployment/StatefulSet/DaemonSet/Job, container picker, previous, follow, search, pause.
- **Shell** – `kubectl exec` terminal (xterm.js) per pod/container.
- **Port-forward** – loopback-only, one tab per forward.
- **AWS SSO login** button (runs your local `aws sso login`).
- **Read-only mode** (default ON) enforced in the Rust backend – blocks apply/delete/scale/restart/cordon/shell.

- **Cost** (v0.2) – billed cost per day / month / year from Cost Explorer (filtered by the cluster's cost-allocation tag), annual run-rate, per-service breakdown, free node-based estimate, and per-namespace allocation. Needs `ce:GetCostAndUsage`; the `eks:cluster-name` tag must be activated under Billing → Cost allocation tags.
- **Optimizer** (v0.2) – node balance score, hot nodes (CPU/memory/pod-limit), concentrated workloads (with topologySpread patch), pods without requests, over-provisioned requests (with $ if estimate loaded), OOM risk, consolidation candidates, descheduler setup. Recommend-only, with copyable commands.

Not in v1 (Lens Plus features): AI agent, Argo/Flux views, extensions marketplace, split-screen windows.

## Prerequisites (each developer machine)
macOS 11+, `kubectl`, `aws` CLI v2 (for EKS), a working `~/.kube/config` (e.g. from `aws eks update-kubeconfig`).

## Build the shareable .dmg (one time, on a Mac)
```bash
cd kubedeck
./scripts/setup.sh        # installs node/rust/kubectl/awscli/cargo-audit/cargo-deny if missing
./scripts/build.sh        # vendor -> icons -> security audit -> tests -> .dmg   (add "universal" for Intel+Apple Silicon)
```
Output: `src-tauri/target/release/bundle/dmg/KubeDeck_0.1.0_*.dmg` and `dist-SHA256.txt`.
Commit the generated `Cargo.lock` and `package-lock.json` after the first successful build; re-run `./scripts/audit.sh` before every release.

## Sharing with the team
Send the `.dmg` plus its SHA-256. The app is ad-hoc signed (not notarised), so on first launch teammates must right-click → Open, or run:
`xattr -dr com.apple.quarantine /Applications/KubeDeck.app`
For frictionless installs, sign + notarise with your Apple Developer ID (set `signingIdentity` in `src-tauri/tauri.conf.json`).

## Dev run
`./scripts/vendor.sh && npx tauri icon src-tauri/app-icon.png && npx tauri dev`

See **SECURITY.md** for the threat model and exactly how credentials are handled.
# kubedeck

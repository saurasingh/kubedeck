# KubeDeck

[![CI](https://github.com/saurasingh/kubedeck/actions/workflows/ci.yml/badge.svg)](https://github.com/saurasingh/kubedeck/actions/workflows/ci.yml) [![Security](https://github.com/saurasingh/kubedeck/actions/workflows/security.yml/badge.svg)](https://github.com/saurasingh/kubedeck/actions/workflows/security.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

A local-only desktop client for Kubernetes on **macOS**, built with [Tauri 2](https://tauri.app) (Rust backend + plain HTML/JS UI).
It gives you the Lens-style workflow (cluster catalog, workload browser, logs, shell, port-forward, metrics) plus **cost monitoring** and a **cluster optimizer**, for clusters on **AWS, Azure, Google Cloud, DigitalOcean, Oracle, or on-prem**.

> **Design rule:** KubeDeck never handles your cloud credentials. All authentication is done by your own `kubectl` and cloud CLIs on your machine. The app has no cloud SDKs, no HTTP client, no telemetry, and no network access of its own. See [SECURITY.md](SECURITY.md).

---

## Contents
1. [Features](#features)
2. [Supported platforms](#supported-platforms)
3. [Requirements](#requirements)
4. [Install (prebuilt .dmg)](#install-prebuilt-dmg)
5. [Build from source](#build-from-source)
6. [Using the app](#using-the-app)
7. [Cost monitoring](#cost-monitoring)
8. [Optimizer](#optimizer)
9. [Sharing with your team](#sharing-with-your-team)
10. [Updating and releasing](#updating-and-releasing)
11. [Project layout](#project-layout)
12. [Troubleshooting](#troubleshooting)
13. [Limitations](#limitations)

---

## Features

| Area | What you get |
|---|---|
| **Cluster catalog** | Reads `~/.kube/config` plus any extra kubeconfig files or folders you add. Pin favourites, one-click connect, warnings for insecure settings. |
| **Overview** | Capacity gauges (pods running vs max, CPU and memory used / requested / allocatable), **time-series bar graphs** for cluster CPU, memory and pod count, node readiness, pod status breakdown, recent warning events. |
| **Node metrics** | Per-node pods running vs max, CPU and memory (used and requested), and a CPU + memory bar graph over time for every node. |
| **Pod metrics** | Top pods by CPU or memory, with CPU and memory graphs over time for a pod, a namespace or all pods, including request and limit lines. |
| **Resource browser** | Nodes, Namespaces, Events, Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, CronJobs, HPAs, Services, Ingresses, ConfigMaps, Secrets, PVC/PV, Helm releases, CRDs and any custom resource. Namespace picker, filter, sortable columns, 5 s auto-refresh. |
| **Details drawer** | YAML view/edit + apply, describe, delete, scale, rolling restart, cordon/uncordon, secret reveal (explicit click). |
| **Logs** | Single pod or a whole Deployment/StatefulSet/DaemonSet/Job; container picker, previous logs, follow, search, pause. |
| **Shell** | `kubectl exec` terminal (xterm.js) per pod/container. |
| **Smart terminal** | **⎈ Terminal** (on a cluster card or in the top bar) opens your own local shell where `kubectl`, `helm` and `k9s` are pinned to that cluster and namespace, with no `--context` needed and several clusters side by side. A status line and the tab title show the live context, prod is shown in red, and `k` = `kubectl`. Your kubeconfig is never modified. |
| **Port-forward** | Loopback-only (`127.0.0.1`), one tab per forward. |
| **Cost** | Daily / monthly / yearly cost, per-service and per-namespace breakdown, node-based estimate. Works on any provider. See [Cost monitoring](#cost-monitoring). |
| **Optimizer** | Balance score, hot nodes, concentrated workloads, missing requests, over-provisioned requests, OOM risk, consolidation candidates, with copyable fixes. See [Optimizer](#optimizer). |
| **Read-only mode** | ON by default, enforced in the Rust backend. Blocks apply / delete / scale / restart / cordon / shell until you switch to *Writable* in the top bar. In smart terminals it blocks cluster-changing `kubectl` / `helm` commands. |
| **AWS SSO login** | Button on the Clusters page that runs your local `aws sso login --profile …`. |

Not included (Lens Plus features): AI agent, Argo CD/Flux views, extensions marketplace, split-screen windows.

## Supported platforms

Connecting works with any kubeconfig. The login plugins below are allow-listed; anything else in a kubeconfig is **blocked** (shown in red on the Clusters page) to protect you from malicious kubeconfigs.

| Platform | Kubeconfig login | CLI you need installed | Cost sources |
|---|---|---|---|
| **AWS EKS** | `aws eks get-token` (or `aws-iam-authenticator token`) | `aws` CLI v2 | AWS billed cost (Cost Explorer), node estimate (AWS Pricing), OpenCost, rate card |
| **Azure AKS** | `kubelogin get-token` | `kubelogin`, `az` | OpenCost, rate card |
| **Google GKE** | `gke-gcloud-auth-plugin` | Google Cloud SDK + `gke-gcloud-auth-plugin` | OpenCost, rate card |
| **DigitalOcean DOKS** | `doctl kubernetes cluster kubeconfig exec-credential` | `doctl` | OpenCost, rate card |
| **Oracle OKE** | `oci ce cluster generate-token` | `oci` CLI | OpenCost, rate card |
| **On-prem / other** (k3s, kind, kubeadm, Rancher, Linode, Hetzner…) | Static token / client cert, or `kubectl oidc-login get-token` | `kubectl` (+ `kubelogin` plugin for OIDC) | OpenCost, rate card |

The platform is auto-detected (from node `providerID` or the login plugin) and can be changed in the Cost screen.

## Requirements

- macOS 11 or later (Apple Silicon or Intel)
- `kubectl` in `/opt/homebrew/bin`, `/usr/local/bin` or `/usr/bin`
- The cloud CLI for your platform (table above), already logged in. Examples: `aws sso login --profile my-profile`, `az login`, `gcloud auth login`.
- A working kubeconfig, e.g. `aws eks update-kubeconfig --name my-cluster --region us-east-1`
- Recommended: FileVault on, and `chmod 600 ~/.kube/config`
- `metrics-server` in the cluster for CPU/memory usage numbers (optional)

> KubeDeck only looks for CLIs in `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin` and the Google Cloud SDK folders. This is deliberate. If you installed a CLI somewhere else (e.g. `~/.krew/bin`, `~/google-cloud-sdk`), symlink it into `/opt/homebrew/bin` or `/usr/local/bin`.

---

## Install (prebuilt .dmg)

1. Get `KubeDeck_<version>_aarch64.dmg` (Apple Silicon) or the universal build from your team.
2. Optional but recommended: verify the checksum against the one that came with it:
   ```bash
   shasum -a 256 KubeDeck_*.dmg
   ```
3. Open the `.dmg` and drag **KubeDeck** into **Applications**.
4. The app is not notarised by Apple, so macOS blocks the first launch. Do **one** of:
   - Right-click KubeDeck in Applications → **Open** → **Open**, or
   - Run: `xattr -dr com.apple.quarantine /Applications/KubeDeck.app`
5. Launch KubeDeck. Your contexts from `~/.kube/config` appear on the **Clusters** page.

---

## Build from source

### 1. One-time setup
```bash
git clone <your-repo-url> kubedeck && cd kubedeck     # or use your existing folder
bash scripts/setup.sh
```
`setup.sh` checks for Xcode command-line tools and Homebrew, then installs whatever is missing: `node`, `kubectl`, `awscli`, the Rust toolchain (via Homebrew `rustup`), `cargo-audit` and `cargo-deny`. The two `cargo install` steps compile from source and can take several minutes.

Open a **new terminal** afterwards so the Rust PATH change takes effect. If `cargo` is still not found:
```bash
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
rustup default stable
```
(`setup.sh` appends this to `~/.zshrc` for you.)

### 2. Build the .dmg
```bash
bash scripts/build.sh              # native architecture
bash scripts/build.sh universal    # Intel + Apple Silicon in one app
```
The script runs, in order: vendor the terminal widget → generate icons → **security audit** → unit tests → build.

Output:
- `src-tauri/target/release/bundle/dmg/KubeDeck_<version>_<arch>.dmg`
- `dist-SHA256.txt` (checksum to share with the dmg)

Only a `.dmg` is produced (no loose `.app`). Install from the `.dmg` as described above. Use `SKIP_AUDIT=1 bash scripts/build.sh` for a quick local rebuild, but run the full build before sharing.

### 3. Run in development mode
```bash
bash scripts/vendor.sh
npx tauri icon src-tauri/app-icon.png     # first time only
npx tauri dev
```
In a debug build you can right-click → *Inspect Element* to see the browser console.

### Scripts

| Script | Purpose |
|---|---|
| `scripts/setup.sh` | Install prerequisites (Homebrew, node, kubectl, awscli, Rust, cargo-audit, cargo-deny). Safe to re-run. |
| `scripts/vendor.sh` | `npm install --ignore-scripts`, `npm audit`, signature check, copy the 3 xterm files into `src/vendor/` and write `SHA256SUMS`. |
| `scripts/audit.sh` | **Release gate.** npm audit, vendored-file checksum, `cargo audit`, `cargo deny` (bans HTTP/TLS/Kubernetes/AWS client crates), dependency list. A non-zero exit means do not ship. |
| `scripts/build.sh` | vendor → icons → audit → tests → `tauri build` → checksum. |

---

## Using the app

1. **Clusters page** – lists every context found. Click **Connect**. Use ★ to pin favourites.
   - Add more kubeconfigs under **Add kubeconfig file or folder** (e.g. `~/.kube/prod-config` or `~/clusters/`). Only registered files can be used.
   - A red **Blocked** message means the kubeconfig uses a login command that is not on the allow-list.
   - Expired AWS SSO? Enter the profile name under **AWS SSO login** and click the button.
2. **Sidebar** – Cluster, Workloads, Network, Config, Storage, Apps (Helm), Custom (CRDs), **Metrics** (Node metrics, Pod metrics) and **Insights** (Cost, Optimizer).
3. **Click any row** to open the details drawer: YAML/edit, Describe, Logs, Shell, Port-forward, Scale, Restart, Delete (depending on resource type).
4. **Top bar** – namespace picker, filter box, and the **Read-only / Writable** switch. Turn on *Writable* only when you need to change something.
5. **Bottom dock** – logs, shells, YAML editors and port-forwards open as tabs. Closing a tab stops its process.
6. Quitting the app stops every shell, log stream and port-forward it started.

To end an AWS SSO session: `aws sso logout`.

---

## Metrics and graphs

The **Overview**, **Metrics → Node metrics** and **Metrics → Pod metrics** pages draw bar graphs of CPU and memory over time, plus a capacity view of pods running against the maximum the nodes allow.

- **Where the data comes from:** `kubectl top nodes` / `kubectl top pods` (metrics-server), sampled every **30 seconds** while you are connected. The cluster needs metrics-server; if it is missing, the pages say so.
- **History:** it starts when you connect, holds up to 2 hours (240 samples), lives **in memory only** and is cleared when you go back to the Clusters page or quit. Pick 15 m / 30 m / 1 h / 2 h with the time-range buttons.
- **Reading the graphs:** each bar is one sample. Bars turn amber above 75% and red above 90% of what the nodes can allocate. Dashed lines show requests (green) and limits (red) so you can see usage against what was reserved.
- **Capacity gauges:** the solid bar is actual usage (or running pods), the light bar is requested/scheduled, and the track is allocatable capacity. For pods the maximum is the sum of each node's `allocatable.pods` (on EKS this is limited by the instance type's network interfaces).
- **Details drawer:** opening a pod or node row also shows its own CPU/memory history.
- For history that survives restarts or goes back days, use a real metrics store (Prometheus, CloudWatch, Azure Monitor, Cloud Monitoring). KubeDeck does not store metrics on disk.

---

## Cost monitoring

Open **Connect → Insights → Cost**. Pick the **Platform** (auto-detected) and a **source**:

### OpenCost / Kubecost (any provider, recommended for non-AWS)
Reads cost data already computed inside your cluster, through `kubectl`'s API-server proxy. No cloud credentials needed.
- Leave namespace/service/port blank to auto-detect, or set them (defaults: `opencost/opencost:9003`, `kubecost/kubecost-cost-analyzer:9090`).
- Shows daily cost, a per-namespace table (CPU, memory, storage, network) and projected monthly/yearly cost.
- OpenCost keeps a short history (about 15 days by default), so **monthly and yearly numbers are projections** from the average daily cost, and the app labels them as such.
- Not installed? The app shows this install command:
  ```bash
  helm install opencost opencost --repo https://opencost.github.io/opencost-helm-chart \
    --namespace opencost --create-namespace
  ```
  OpenCost needs a Prometheus; see <https://opencost.io/docs/installation/install>.

### Rate card (any provider, including on-prem)
Enter your own **$ per vCPU-hour**, **$ per GiB-hour** and **fixed $ per month** (control plane, load balancers, etc.). The app prices your actual nodes and shows daily / monthly / yearly totals. Defaults are OpenCost's generic rates; replace them with yours. Rates are saved locally on your machine.

### AWS billed cost (EKS only)
Real spend from AWS Cost Explorer, run by your **local `aws` CLI** (read-only).
- Daily (last 30 days), monthly (last 12 months), yearly (trailing 12 months, year to date, run-rate), per-service breakdown.
- The profile, region and cluster name are prefilled from your kubeconfig. Cost is filtered by a tag, default `eks:cluster-name = <cluster>`.
- **One-time AWS setup:** activate the tag in *Billing → Cost allocation tags* (data appears within ~24 h). If all numbers are 0, this is why.
- **IAM permissions (read-only):** `ce:GetCostAndUsage` for billed cost, `pricing:GetProducts` for the node estimate.
- Each *Load billed cost* click makes 2 Cost Explorer requests (about $0.02). It never refreshes automatically.
- Only resources carrying the tag are counted; untagged shared costs (e.g. NAT gateways) may be missing. The control plane is shown as an estimate ($0.10/h).
- **Estimate from nodes (free):** on-demand Linux price × node count. Excludes EBS, data transfer, Savings Plans/RIs, Spot discounts.

### Cost by namespace
**Allocate by namespace** splits the total across namespaces by their CPU and memory requests (50/50) and shows idle capacity. It is an estimate, not an invoice.

---

## Optimizer

**Connect → Insights → Optimizer → Analyze cluster.** It is **read-only**: it never changes the cluster. It shows findings with commands/YAML you copy and run yourself.

| Finding | Why it matters | What you get |
|---|---|---|
| Hot node | One node carries far more than its node-group peers, or is near its pod limit | The biggest movable workloads, `cordon` / `drain` commands |
| Concentrated workload | Replicas packed on one node or zone | `kubectl patch` adding topology-spread constraints |
| Pods without requests | The scheduler can't balance what it can't see | LimitRange YAML |
| Over-provisioned requests | Requests ≫ real usage waste money and make nodes look full | Suggested requests, `kubectl set resources` commands, $/month if a cost estimate is loaded |
| OOM risk | Pods near/over memory limits or OOMKilled | The affected pods |
| Consolidation | Nodes you could remove | Candidates, saving, and platform-specific autoscaler settings (Karpenter on AWS, `optimize-utilization` on GKE, autoscaler profile on AKS) |
| Descheduler | Make rebalancing automatic | Helm install + example policy |
| Unhealthy nodes | NotReady / cordoned but loaded | Inspect / uncordon commands |

The **balance score** is `100 − 2.5 × average std-dev` of node load (requested CPU/memory) within each node group. Usage-based checks use one `kubectl top` snapshot; confirm against a busy period before applying right-sizing suggestions.

---

## Sharing with your team

1. Run the **full** build (`bash scripts/build.sh`, without `SKIP_AUDIT`).
2. Send teammates the `.dmg` and its SHA-256 from `dist-SHA256.txt`.
3. They follow [Install](#install-prebuilt-dmg). Each person needs `kubectl` and their cloud CLI installed and logged in.
4. For a no-warning install, sign and notarise with an Apple Developer ID: set `bundle.macOS.signingIdentity` in `src-tauri/tauri.conf.json` and notarise the result. Until then, teammates must use the right-click → Open step.
5. A shared repo works too: teammates can `git clone` and run `bash scripts/setup.sh && bash scripts/build.sh` themselves.

---

## Updating and releasing

**Before every release:**
```bash
bash scripts/audit.sh        # must pass
bash scripts/build.sh        # builds the dmg
```
New security advisories can appear at any time, so re-run the audit before each release even if you changed nothing.

**Automated release (GitHub Actions):** `.github/workflows/release.yml` builds a universal (Intel + Apple Silicon) `.dmg` on GitHub's macOS runners, runs the dependency audit and tests first, and attaches the `.dmg` plus `SHA256SUMS.txt` to a **draft** release.
1. Bump `version` in `src-tauri/tauri.conf.json` **and** `src-tauri/Cargo.toml` (they must match the tag), commit and push.
2. Tag and push: `git tag v0.4.0 && git push origin v0.4.0`.
3. Watch the **Actions** tab. When it finishes, open **Releases**, review the draft, and click **Publish**.
4. Dry run without a release: **Actions → Release → Run workflow** (the dmg is kept as a downloadable build artifact for 14 days).
5. Optional signing/notarisation: add the Apple secrets listed in the workflow and uncomment them.

**What to commit:** source, `LICENSE`, `NOTICE`, `src/vendor/` (+ `SHA256SUMS`), `package-lock.json`, `src-tauri/Cargo.lock`, `src-tauri/icons/`, `.github/workflows/`. **Do not commit:** `node_modules/`, `src-tauri/target/`, `src-tauri/gen/`, `dist-SHA256.txt` (see `.gitignore`).

**Updating dependencies deliberately:**
```bash
cd src-tauri && cargo update && cd ..
npm update
bash scripts/audit.sh        # commit new lockfiles only if this passes
```

**Applying an update zip** (if someone sends you one): unzip from the folder that **contains** the project, not inside it, so files land in the right place:
```bash
cd <parent-of-project>
unzip -o kubedeck-vX.Y-update.zip
cd kubedeck && SKIP_AUDIT=1 bash scripts/build.sh
```
If an extra nested `kubedeck/kubedeck` folder appears, merge it and delete it: `cp -R kubedeck/. . && rm -rf kubedeck`.

**Version number:** shown in the `.dmg` file name; change `version` in `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.

---

## Project layout

```
kubedeck/
├── README.md, SECURITY.md
├── package.json, package-lock.json, .npmrc      # build tooling + xterm (pinned, no install scripts)
├── deny.toml                                    # cargo-deny policy (bans network/cloud client crates)
├── scripts/                                     # setup, vendor, audit, build
├── src/                                         # UI (no framework, no remote content)
│   ├── index.html, style.css
│   ├── app.js          # catalog, resource browser, drawer, dock (logs/shell/YAML/port-forward)
│   ├── kd-util.js      # shared helpers, platform detection, bar charts
│   ├── metrics.js      # metrics sampler, time-series graphs, node/pod metric pages
│   ├── cost.js         # cost screen (OpenCost, rate card, AWS)
│   ├── advisor.js      # optimizer analysis
│   └── vendor/         # xterm.js, xterm.css, addon-fit.js + SHA256SUMS
└── src-tauri/
    ├── Cargo.toml, Cargo.lock, tauri.conf.json  # CSP, bundle settings
    ├── capabilities/default.json                # webview permissions (events only)
    ├── app-icon.png, icons/
    └── src/
        ├── main.rs     # kubectl wrapper, kubeconfig policy, logs/shell/port-forward
        └── cost.rs     # OpenCost proxy, AWS cost/pricing via local aws CLI
```

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `sh: setup.sh: Operation not permitted` | macOS blocked the file. Run `xattr -cr <project folder>`, move the project out of Downloads/Desktop/Documents (e.g. `mv ~/Downloads/kubedeck ~/kubedeck`), and run `bash scripts/setup.sh` (the script is in `scripts/`). If it persists, allow your terminal under *System Settings → Privacy & Security → Files and Folders / Full Disk Access*. |
| `rustup-init: command not found` | Old script. Pull the latest `setup.sh`, or run `export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"; rustup default stable`. |
| `cargo: command not found` | Open a new terminal, or run the PATH line above. |
| `KubeDeck.app does not exist` | The build produces only a `.dmg`. Open `src-tauri/target/release/bundle/dmg/*.dmg` and install from it. |
| App won't open ("damaged" / unidentified developer) | `xattr -dr com.apple.quarantine /Applications/KubeDeck.app`, or right-click → Open. |
| New features missing after an update | You opened an old copy, or the update files landed in a nested folder. Check `grep -c PROVIDERS src/cost.js` (should be ≥ 1), merge any nested `kubedeck/kubedeck`, rebuild with `rm -rf src-tauri/target/release/bundle && touch src-tauri/build.rs src/index.html && SKIP_AUDIT=1 bash scripts/build.sh`, and replace the app in Applications. |
| `kubectl not found` banner | `brew install kubectl` (must end up in `/opt/homebrew/bin`, `/usr/local/bin` or `/usr/bin`). |
| Context shows **Blocked: exec plugin … not on the allow-list** | The kubeconfig runs a login command KubeDeck doesn't trust. Regenerate it with the cloud's standard command (`aws eks update-kubeconfig`, `az aks get-credentials` + `kubelogin convert-kubeconfig`, `gcloud container clusters get-credentials`, `doctl kubernetes cluster kubeconfig save`). |
| GKE: login fails | Install the plugin: `gcloud components install gke-gcloud-auth-plugin`, and make sure it is under `/opt/homebrew/share/google-cloud-sdk/bin` or linked into `/opt/homebrew/bin`. |
| Connect fails with expired/SSO/token error | Log in again with your cloud CLI (AWS: `aws sso login --profile …`, or use the button on the Clusters page). |
| AWS cost shows $0 everywhere | The cost-allocation tag isn't activated yet (Billing → Cost allocation tags; wait up to 24 h), or try another tag preset. |
| `AccessDenied` on cost | Your role needs `ce:GetCostAndUsage` (billed) or `pricing:GetProducts` (estimate). |
| OpenCost "not reachable" | Install OpenCost/Kubecost (command shown in the app), or set the correct namespace/service/port. Your RBAC must allow `services/proxy`. |
| No CPU/memory usage columns or empty graphs | The cluster has no metrics-server (`kubectl top nodes` must work). Graphs also need a minute or two of samples after connecting. |
| Edit/delete/shell buttons say "Read-only mode is ON" | Flip the top-bar switch to **Writable**. |
| `cargo audit` / `cargo deny` fails | Don't ship. Read the advisory, update the dependency (`cargo update -p <crate>`), re-run `bash scripts/audit.sh`. If it flags something new from Tauri itself, update Tauri or open an issue. |
| Build error in Rust | Paste the last 30 lines of the build output to whoever maintains the project. |

---

## Limitations

- macOS only (the Rust code and scripts assume macOS paths).
- Ad-hoc signed, not notarised, unless you add an Apple Developer ID.
- Billed cost is built in for AWS only. Azure/GCP use OpenCost or the rate card.
- OpenCost history is short, so monthly/yearly figures from it are projections.
- Namespace cost allocation and the node estimate are approximations, not invoices.
- Optimizer suggestions use point-in-time data and are advice, not automation.
- `kubectl exec` and `apply` are powerful; read-only mode is a guard rail, not a substitute for least-privilege Kubernetes RBAC.
- A malicious or compromised cluster can return hostile data; the UI renders it as plain text only.

## Contributing
Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) (design rules, how to run the checks) and the [Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately as described in [SECURITY.md](SECURITY.md#reporting-a-vulnerability).

## License
Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). KubeDeck is an independent project and is not affiliated with Lens or Mirantis.

# KubeDeck security model

## Reporting a vulnerability
**Please do not open a public issue for security problems.** Use GitHub's private reporting: repository **Security → Report a vulnerability** (<https://github.com/saurasingh/kubedeck/security/advisories/new>). Include the affected version, steps to reproduce, and the impact you see. Do not include real credentials or kubeconfigs.

What to expect: an acknowledgement within 5 working days, a fix or mitigation plan as soon as it is confirmed, and credit in the release notes if you want it. This is a volunteer-maintained project, so these are targets, not guarantees. Only the latest release is supported.

In scope: credential or kubeconfig exposure, command or argument injection through kubeconfig contents or cluster data, bypass of the read-only mode or the exec-plugin allow-list, anything that makes the app open a network connection, and supply-chain problems in dependencies.


## Credentials: what happens and what does not
| Concern | Design |
|---|---|
| Who authenticates to EKS? | Your **local `kubectl`**, which runs your **local `aws eks get-token`** (the standard kubeconfig exec plugin), using `~/.aws` on your machine. |
| Does KubeDeck read AWS keys / profiles? | **No.** It never opens `~/.aws`. It forwards only the profile/region *name* env vars to the local CLI. No AWS access-key variables are forwarded. |
| Is the kubeconfig copied or stored? | **No.** It is read in place by kubectl. KubeDeck stores only file *paths* (`config.json`, mode 0600) in its app-data folder. `kubectl config view` is run without `--raw`, so certs/tokens are redacted before we ever see them. |
| Encryption in transit | kubectl ↔ API server is TLS (kubectl's own stack). KubeDeck makes **no network connections of its own**; the webview CSP is `connect-src ipc:` only; no updater, no telemetry, no HTTP plugin. |
| Encryption at rest | KubeDeck holds no secrets at rest. Your kubeconfig / `~/.aws` live where they already do – enable **FileVault** and keep kubeconfig at `chmod 600` (the app warns if not). EKS exec-plugin kubeconfigs contain no long-lived token. |
| Secret values | Stripped in the backend from all list responses (and `last-applied` annotations). Only an explicit "Reveal values" click fetches them, shown in memory only, never logged or written. Secrets are never offered as editable YAML. |

## Cost & optimizer (v0.2)
- The app never calls AWS itself. For cost it runs **your local `aws` CLI** with two fixed, read-only calls: `aws ce get-cost-and-usage` and `aws pricing get-products`. Profile/region/tag inputs are strictly validated and passed as argv (no shell). SSO/credentials are resolved by the aws CLI from `~/.aws`; KubeDeck never reads them.
- Minimal IAM needed: `ce:GetCostAndUsage` (billed cost) and `pricing:GetProducts` (estimate). No write permissions.
- Cost Explorer calls are billed by AWS (~$0.01 each); they run only when you click **Load billed cost**, never on auto-refresh. Results are held in memory only.
- The optimizer is **read-only analysis**: it produces kubectl/YAML for you to review and run yourself; it never modifies the cluster.

## Multi-cloud (v0.3)
- **Auth** stays delegated to your local CLIs. The kubeconfig exec allow-list now covers `aws eks get-token`, `aws-iam-authenticator`, `kubelogin` (AKS), `gke-gcloud-auth-plugin` (GKE), `doctl kubernetes cluster kubeconfig exec-credential` (DOKS), `oci ce cluster generate-token` (OKE) and `kubectl oidc-login get-token` (on-prem OIDC). Anything else is still blocked, with strict flag allow-lists for doctl/oci so those CLIs can't be abused to run other commands.
- **Provider-agnostic cost** reads OpenCost/Kubecost *through kubectl's API-server service proxy* (fixed paths, validated namespace/service/port/window) - no cloud credentials and no extra network path. The **rate card** is pure local arithmetic (rates saved in local browser storage; no secrets).
- Only the AWS billing tab invokes a cloud CLI itself (`aws ce`, `aws pricing`).

## Hardening in the code
- **Zero SDK/HTTP crates.** Rust deps: `tauri`, `serde`, `serde_json`, `portable-pty` (+ their transitive deps). `deny.toml` fails the audit if `reqwest/hyper/openssl/rustls/kube/aws-*` ever appear.
- **Malicious-kubeconfig defence.** Before running kubectl, the exec plugin is checked against an allow-list: `aws eks get-token` only (no other aws subcommand/flag), `aws-iam-authenticator token`, `kubelogin get-token`, `gke-gcloud-auth-plugin`. Absolute command paths must be in trusted dirs; exec `env` limited to AWS profile/region names (blocks `DYLD_*`, `PATH`, etc.); `auth-provider cmd-path` rejected. Blocked contexts show in red and cannot connect. TLS-verify-off and `proxy-url` clusters show warnings.
- **No shell for app commands.** Every subprocess KubeDeck runs for you uses argv arrays. Resource/namespace/name/selector/target/port inputs are strictly validated (no leading `-`, restricted charset).
- **Scrubbed environment.** `env_clear()` + fixed `PATH` (`/opt/homebrew/bin:/usr/local/bin:/usr/bin:…`); kubectl/aws are resolved only from those dirs (never CWD or user PATH). `KUBECONFIG` is never inherited – exactly one validated, registered file is passed.
- **Only registered kubeconfigs** can be targeted (canonical-path check), so a compromised UI cannot point kubectl at arbitrary files.
- **Read-only default** enforced server-side; port-forwards bind `127.0.0.1` only.
- **Smart terminal (local shell).** "⎈ Terminal" deliberately opens *your own* login shell (zsh/bash from `/bin`, `/opt/homebrew/bin` or `/usr/local/bin`; environment scrubbed except for basic variables), only after the context has passed the same exec-plugin policy as every other command. Pinning uses a per-tab overlay kubeconfig in a private `0700` directory, removed when the tab closes. The overlay holds only the context name, namespace and cluster/user names: no credentials are copied and your kubeconfig is never written to. In read-only mode the shell still opens, but cluster-changing `kubectl`/`helm` commands are refused and `k9s` runs `--readonly`. This is an accident guard, not a sandbox: you can always call `command kubectl` or a full path.
- **Webview lock-down.** Strict CSP (no remote scripts/frames/connect, `script-src 'self'`), `freezePrototype`, navigation limited to the bundled UI, capability = `core:event:default` only (no fs/shell/http/opener/dialog). All cluster text is rendered via `textContent` (no `innerHTML`).
- **Supply chain.** npm: pinned exact versions, `ignore-scripts=true`, `npm audit` + `npm audit signatures`; only 3 xterm files are vendored with SHA-256 pinning. Cargo: `Cargo.lock` committed, `cargo audit`, `cargo deny` (bans + registry allow-list).

## Honest limitations
- **No independent security audit.** This project has not been independently audited. CI runs automated checks (cargo audit / cargo deny, npm audit, CodeQL, secret scanning, dependency review) but they do not replace a human review. Treat it accordingly in sensitive environments, and see `docs/SECURITY-TESTING.md` for how to verify the security claims yourself.
- A malicious or compromised **cluster** can still return hostile data; the UI treats it as text only.
- The smart terminal is a normal local shell with your user's full rights, just like Terminal.app. Treat it the same way.
- `kubectl exec`/apply are powerful by nature; read-only mode is a guard rail, not an RBAC substitute. Use least-privilege roles.
- The exec allow-list is checked immediately before use; a local attacker who can already write your kubeconfig can race it (they could equally edit your shell rc).
- Ad-hoc signed, not notarised, unless you add a Developer ID.
- Apple Silicon/Intel: default build is native arch; pass `universal` for both.

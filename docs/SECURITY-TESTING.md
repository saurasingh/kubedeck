# Security testing guide

How to verify KubeDeck's security claims yourself. Automated checks run in CI; the manual checks below cover what tools cannot.

## Automated (CI)

| Check | Where | What it catches |
|---|---|---|
| `cargo audit`, `cargo deny` | ci.yml | Known-vulnerable / yanked / banned / untrusted-source Rust crates |
| `npm audit`, `npm audit signatures` | ci.yml | Known-vulnerable npm packages, tampered packages |
| `cargo test`, `npm test` | ci.yml | Validator, exec-policy and JS logic regressions |
| CodeQL | security.yml | Injection, XSS, unsafe patterns (JS + Rust) |
| gitleaks | security.yml | Committed secrets (full history) |
| Dependency review | security.yml (PRs) | New risky or disallowed-licence dependencies |
| SBOM (CycloneDX) | security.yml | Inventory of every shipped component |
| Scorecard | scorecard.yml | Repo hygiene (branch protection, pinning, ...) |
| Build provenance | release.yml | Proves a .dmg was built by this repo's workflow |

## Manual checks before each release

1. **No network egress from the app.** Run Little Snitch / LuLu (or `sudo nettop -p KubeDeck`). Open the app, browse clusters. Expected: connections only from child `kubectl`/`aws` processes, none from KubeDeck itself.
2. **Credentials never persisted.** After use: `grep -r "AKIA\|aws_secret\|token:" ~/Library/Application\ Support/*kubedeck* ~/Library/WebKit/*kubedeck* 2>/dev/null` should find nothing.
3. **Malicious kubeconfig.** Register a kubeconfig whose exec plugin is `/bin/sh -c ...`, `aws` with `--endpoint-url`, or an `auth-provider cmd-path`. Expected: context shown as *blocked* with a reason; nothing executes.
4. **Read-only mode.** With the toggle on, try apply/delete/scale/restart/cordon: all refused. Toggle off and confirm they work.
5. **Secrets.** Open a Secret: values hidden until explicit reveal; never in YAML view or logs.
6. **XSS / CSP.** Create a pod named/labelled `<img src=x onerror=alert(1)>` on a test cluster (kind). Expected: rendered as text, no alert. DevTools (debug build) shows no CSP violations.
7. **Port-forward scope.** `lsof -iTCP -sTCP:LISTEN -P | grep kubectl` shows 127.0.0.1 only.
8. **Release artifact.** `shasum -a 256 KubeDeck_*.dmg`, `gh attestation verify KubeDeck_*.dmg -R saurasingh/kubedeck`.

Use a disposable [kind](https://kind.sigs.k8s.io/) cluster for 3-7.

## Optional deeper testing

- `cargo install cargo-fuzz` and fuzz `check_exec` / `check_selector` / `check_name` with arbitrary input.
- `cargo geiger` to confirm dependencies' `unsafe` surface.
- `cargo vet` or `cargo supply-chain` to review crate publishers.
- An independent review or pen test before wider internal rollout.

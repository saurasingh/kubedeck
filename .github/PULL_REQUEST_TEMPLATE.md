## What and why
<!-- What does this change, and why is it needed? -->

## How I tested
<!-- Cluster types tried (EKS / AKS / GKE / on-prem), screenshots for UI changes -->

## Checklist
- [ ] `npm test`, `cargo test` and `bash scripts/audit.sh` pass locally
- [ ] No credentials, kubeconfigs, tokens or internal hostnames in the diff
- [ ] No new network code or SDKs; any new dependency is justified below
- [ ] Anything that changes a cluster goes through the read-only check and a confirmation
- [ ] README / SECURITY.md updated if behaviour or the security model changed
- [ ] Tests added or updated

## New dependencies (if any)
<!-- crate/package, version, why it is needed, license, result of the audit -->

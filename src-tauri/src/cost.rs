// Cost monitoring backend (multi-cloud).
//   * Provider-agnostic: OpenCost / Kubecost allocation data is read THROUGH kubectl's API-server
//     service proxy (`kubectl get --raw /api/v1/namespaces/<ns>/services/<svc>:<port>/proxy/...`),
//     so no cloud credentials are involved at all and it works on any cluster (cloud or on-prem).
//   * AWS-only extras below use the local aws CLI (read-only, fixed subcommands).
//
// SECURITY: KubeDeck never talks to AWS itself. It runs the user's local `aws` CLI with
// FIXED, READ-ONLY subcommands only:
//     aws ce get-cost-and-usage      (IAM: ce:GetCostAndUsage)
//     aws pricing get-products       (IAM: pricing:GetProducts)
// Credentials/SSO tokens are resolved by the aws CLI from ~/.aws on this machine;
// this process never reads them. All user-supplied values are validated below and
// passed as argv entries (no shell).
use super::*;

fn valid_profile(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && !s.starts_with('-')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.@".contains(c))
}
fn valid_region(s: &str) -> bool {
    !s.is_empty() && s.len() <= 25 && !s.starts_with('-')
        && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}
fn valid_tag(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && !s.starts_with('-')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || ":_.-/@".contains(c))
}
fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b[4] == b'-' && b[7] == b'-'
        && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}
fn valid_itype(s: &str) -> bool {
    !s.is_empty() && s.len() <= 40 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// aws CLI invocation: optional profile, explicit region, JSON output, no pager.
fn aws_cmd(profile: &str, region: &str) -> Result<Command, String> {
    if !valid_region(region) { return Err("invalid region".into()); }
    let mut c = base_cmd(&find_bin("aws")?);
    if !profile.is_empty() {
        if !valid_profile(profile) { return Err("invalid AWS profile name".into()); }
        c.args(["--profile", profile]);
    }
    c.args(["--region", region, "--output", "json", "--no-cli-pager"]);
    Ok(c)
}

fn flag_val(args: &[String], name: &str) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == name { return args.get(i + 1).cloned(); }
        if let Some(v) = args[i].strip_prefix(&format!("{name}=")) { return Some(v.to_string()); }
        i += 1;
    }
    None
}

fn valid_svc(s: &str) -> bool {
    !s.is_empty() && s.len() <= 63 && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// OpenCost / Kubecost allocation via the Kubernetes API-server service proxy (no cloud credentials).
/// namespace/service/port empty => auto-detect common installs.
#[tauri::command]
pub async fn cost_opencost(
    app: AppHandle, target: Target, namespace: String, service: String, port: String,
    window: String, aggregate: String,
) -> Result<Value, String> {
    blocking(move || {
        if !["namespace", "controller", "pod", "node"].contains(&aggregate.as_str()) { return Err("invalid aggregate".into()); }
        let wb = window.as_bytes();
        if !(wb.len() >= 2 && wb.len() <= 3 && wb[wb.len() - 1] == b'd' && wb[..wb.len() - 1].iter().all(|c| c.is_ascii_digit())) {
            return Err("window must look like 14d".into());
        }
        let (kc, ctx) = resolve(&app, &target)?;
        let mut cands: Vec<(String, String, String, String)> = vec![];
        if !namespace.is_empty() || !service.is_empty() || !port.is_empty() {
            if !valid_svc(&namespace) || !valid_svc(&service) || port.is_empty() || port.len() > 5 || !port.chars().all(|c| c.is_ascii_digit()) {
                return Err("invalid namespace / service / port".into());
            }
            for p in ["/allocation/compute", "/model/allocation"] {
                cands.push((namespace.clone(), service.clone(), port.clone(), p.to_string()));
            }
        } else {
            for (n, sv, po, pa) in [
                ("opencost", "opencost", "9003", "/allocation/compute"),
                ("kubecost", "kubecost-cost-analyzer", "9090", "/model/allocation"),
                ("opencost", "opencost", "9090", "/model/allocation"),
            ] {
                cands.push((n.into(), sv.into(), po.into(), pa.into()));
            }
        }
        let mut errors = vec![];
        for (n, sv, po, pa) in cands {
            let url = format!("/api/v1/namespaces/{n}/services/{sv}:{po}/proxy{pa}?window={window}&aggregate={aggregate}&step=1d&accumulate=false");
            let mut c = kubectl(&kc, &ctx)?;
            c.args(["get", "--raw", url.as_str(), "--request-timeout=60s"]);
            match run(c, None).and_then(|o| serde_json::from_str::<Value>(&o).map_err(|e| e.to_string())) {
                Ok(v) if v.get("data").map_or(false, |d| !d.is_null()) => {
                    return Ok(json!({ "source": { "namespace": n, "service": sv, "port": po, "path": pa }, "data": v["data"] }));
                }
                Ok(v) => errors.push(format!("{n}/{sv}:{po}{pa}: {}", v.get("message").and_then(|m| m.as_str()).unwrap_or("empty response"))),
                Err(e) => errors.push(format!("{n}/{sv}:{po}{pa}: {}", e.lines().next().unwrap_or(""))),
            }
        }
        Err(format!("OpenCost/Kubecost not reachable:\n{}", errors.join("\n")))
    }).await
}

/// Derive AWS profile / region / cluster name from the kubeconfig context (exec plugin args/env, or EKS ARN).
#[tauri::command]
pub async fn cost_info(app: AppHandle, target: Target) -> Result<Value, String> {
    blocking(move || {
        let (kc, ctx) = resolve(&app, &target)?;
        let mut c = base_cmd(&find_bin("kubectl")?);
        c.args(["config", "view", "--minify", "--kubeconfig"]).arg(&kc);
        c.args(["--context", ctx.as_str(), "-o", "json"]);
        let v: Value = serde_json::from_str(&run(c, None)?).map_err(|e| e.to_string())?;
        let ex = v.pointer("/users/0/user/exec").cloned().unwrap_or(Value::Null);
        let args: Vec<String> = ex.get("args").and_then(|a| a.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        let env = |k: &str| -> Option<String> {
            ex.get("env").and_then(|e| e.as_array()).and_then(|e| e.iter().find(|x| x.get("name").and_then(|n| n.as_str()) == Some(k)))
                .and_then(|x| x.get("value")).and_then(|x| x.as_str()).map(String::from)
        };
        let mut profile = flag_val(&args, "--profile").or_else(|| env("AWS_PROFILE"));
        let mut region = flag_val(&args, "--region").or_else(|| env("AWS_REGION")).or_else(|| env("AWS_DEFAULT_REGION"));
        let mut cluster = flag_val(&args, "--cluster-name").or_else(|| flag_val(&args, "--cluster-id"));
        if let Some(rest) = ctx.strip_prefix("arn:aws:eks:") {
            let parts: Vec<&str> = rest.split(':').collect();
            if region.is_none() { region = parts.first().map(|s| s.to_string()); }
            if cluster.is_none() { cluster = rest.split("cluster/").nth(1).map(String::from); }
        }
        profile = profile.filter(|p| valid_profile(p));
        region = region.filter(|r| valid_region(r));
        cluster = cluster.filter(|c| valid_tag(c));
        let exec_cmd = ex.get("command").and_then(|x| x.as_str()).map(|c| c.rsplit('/').next().unwrap_or(c).to_string());
        let server = v.pointer("/clusters/0/cluster/server").and_then(|x| x.as_str()).unwrap_or("").to_string();
        Ok(json!({ "profile": profile, "region": region, "cluster": cluster, "execCommand": exec_cmd, "server": server }))
    }).await
}

/// Billed cost from Cost Explorer for resources carrying tag key=value (e.g. eks:cluster-name=my-cluster).
#[tauri::command]
pub async fn cost_query(
    profile: String, tag_key: String, tag_value: String,
    start: String, end: String, granularity: String,
) -> Result<Value, String> {
    blocking(move || {
        if !valid_tag(&tag_key) || !valid_tag(&tag_value) { return Err("invalid tag key/value".into()); }
        if !valid_date(&start) || !valid_date(&end) { return Err("invalid date".into()); }
        if granularity != "DAILY" && granularity != "MONTHLY" { return Err("invalid granularity".into()); }
        // Cost Explorer is a global endpoint served from us-east-1.
        let mut c = aws_cmd(&profile, "us-east-1")?;
        let filter = json!({ "Tags": { "Key": tag_key, "Values": [tag_value] } }).to_string();
        c.args(["ce", "get-cost-and-usage"]);
        let tp = format!("Start={start},End={end}");
        c.args(["--time-period", tp.as_str()]);
        c.args(["--granularity", granularity.as_str(), "--metrics", "UnblendedCost"]);
        c.args(["--group-by", "Type=DIMENSION,Key=SERVICE"]);
        c.args(["--filter", filter.as_str()]);
        serde_json::from_str(&run(c, None)?).map_err(|e| e.to_string())
    }).await
}

fn on_demand_price(profile: &str, itype: &str, region: &str) -> Result<f64, String> {
    // Pricing API endpoint lives in us-east-1.
    let mut c = aws_cmd(profile, "us-east-1")?;
    c.args(["pricing", "get-products", "--service-code", "AmazonEC2", "--max-results", "1", "--filters"]);
    for (f, v) in [
        ("instanceType", itype), ("regionCode", region), ("operatingSystem", "Linux"),
        ("tenancy", "Shared"), ("preInstalledSw", "NA"), ("capacitystatus", "Used"),
    ] {
        c.arg(format!("Type=TERM_MATCH,Field={f},Value={v}"));
    }
    let out: Value = serde_json::from_str(&run(c, None)?).map_err(|e| e.to_string())?;
    let item = out.pointer("/PriceList/0").and_then(|x| x.as_str()).ok_or("no price found")?;
    let item: Value = serde_json::from_str(item).map_err(|e| e.to_string())?;
    let od = item.pointer("/terms/OnDemand").and_then(|x| x.as_object()).and_then(|o| o.values().next()).ok_or("no on-demand term")?;
    let dim = od.get("priceDimensions").and_then(|x| x.as_object()).and_then(|o| o.values().next()).ok_or("no price dimension")?;
    dim.pointer("/pricePerUnit/USD").and_then(|x| x.as_str()).and_then(|s| s.parse::<f64>().ok()).ok_or_else(|| "bad price".to_string())
}

/// Fallback estimate: node list from the cluster + on-demand hourly prices from the AWS Pricing API.
#[tauri::command]
pub async fn cost_prices(app: AppHandle, target: Target, profile: String, region: String) -> Result<Value, String> {
    blocking(move || {
        if !valid_region(&region) { return Err("invalid region".into()); }
        let (kc, ctx) = resolve(&app, &target)?;
        let mut c = kubectl(&kc, &ctx)?;
        c.args(["get", "nodes", "-o", "json", "--request-timeout=30s"]);
        let v: Value = serde_json::from_str(&run(c, None)?).map_err(|e| e.to_string())?;
        let mut types: Vec<String> = vec![];
        let mut nodes = vec![];
        for n in v.get("items").and_then(|i| i.as_array()).cloned().unwrap_or_default() {
            let l = n.pointer("/metadata/labels").cloned().unwrap_or(Value::Null);
            let lv = |k: &str| l.get(k).and_then(|x| x.as_str()).map(String::from);
            let it = lv("node.kubernetes.io/instance-type").or_else(|| lv("beta.kubernetes.io/instance-type")).unwrap_or_default();
            let cap = lv("eks.amazonaws.com/capacityType").or_else(|| lv("karpenter.sh/capacity-type")).unwrap_or_else(|| "ON_DEMAND".into());
            if valid_itype(&it) && !types.contains(&it) && types.len() < 30 { types.push(it.clone()); }
            nodes.push(json!({ "name": n.pointer("/metadata/name"), "type": it, "capacity": cap.to_uppercase().replace('-', "_") }));
        }
        let mut prices = serde_json::Map::new();
        let mut errors = vec![];
        for t in &types {
            match on_demand_price(&profile, t, &region) {
                Ok(p) => { prices.insert(t.clone(), json!(p)); }
                Err(e) => { prices.insert(t.clone(), Value::Null); errors.push(format!("{t}: {e}")); }
            }
        }
        Ok(json!({ "nodes": nodes, "prices": prices, "errors": errors }))
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validators() {
        assert!(valid_profile("my-sso.profile") && !valid_profile("--x") && !valid_profile("a b"));
        assert!(valid_region("us-east-1") && !valid_region("US;rm"));
        assert!(valid_tag("eks:cluster-name") && !valid_tag("a b") && !valid_tag(""));
        assert!(valid_date("2026-11-28") && !valid_date("2026/11/28") && !valid_date("2026-11-2x"));
        assert!(valid_itype("m5.large") && !valid_itype("m5 large"));
    }
    #[test]
    fn svc_names() {
        assert!(valid_svc("kubecost-cost-analyzer") && !valid_svc("a/b") && !valid_svc("Up") && !valid_svc(""));
    }
    #[test]
    fn flags() {
        let a: Vec<String> = ["eks", "get-token", "--cluster-name", "c1", "--region=eu-west-1"].iter().map(|s| s.to_string()).collect();
        assert_eq!(flag_val(&a, "--cluster-name").as_deref(), Some("c1"));
        assert_eq!(flag_val(&a, "--region").as_deref(), Some("eu-west-1"));
        assert_eq!(flag_val(&a, "--profile"), None);
    }
}

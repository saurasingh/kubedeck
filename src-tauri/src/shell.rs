// Smart terminal: a local login shell pinned to one cluster.
//
// Each terminal gets a private session directory (0700, removed when the tab closes) holding:
//  * kubeconfig.json - an overlay with only `current-context` and that context's namespace.
//    It is placed first in KUBECONFIG, ahead of the user's real kubeconfig, so kubectl /
//    helm / k9s resolve the pinned context. No credentials are copied: users and clusters
//    still come from the user's own file, which is never written to.
//  * kd.sh - helpers (context indicator, `k` alias, read-only guard), plus zsh / bash
//    startup shims that load the user's own rc files first and kd.sh last.
//  * ro - present while the app is in read-only mode (kept in sync by `set_read_only`).
use serde_json::json;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const KD_SH: &str = include_str!("shell/kd.sh");

/// Extra variables a local shell keeps on top of `ENV_PASS` (things a dev shell expects).
pub const SHELL_ENV_PASS: &[&str] =
    &["LOGNAME", "SHELL", "SSH_AUTH_SOCK", "LC_ALL", "LC_CTYPE", "EDITOR", "VISUAL", "PAGER"];

/// Shells we are willing to start: (path, is_zsh). Only system / Homebrew locations.
const SHELLS: &[(&str, bool)] = &[
    ("/bin/zsh", true), ("/opt/homebrew/bin/zsh", true), ("/usr/local/bin/zsh", true),
    ("/bin/bash", false), ("/opt/homebrew/bin/bash", false), ("/usr/local/bin/bash", false),
];

/// The user's login shell if it is a known zsh / bash, else /bin/zsh (the macOS default).
pub fn pick_shell(login_shell: Option<&str>) -> (PathBuf, bool) {
    if let Some(s) = login_shell {
        if let Some((p, z)) = SHELLS.iter().find(|(p, _)| *p == s) {
            if Path::new(p).is_file() {
                return (PathBuf::from(p), *z);
            }
        }
    }
    (PathBuf::from("/bin/zsh"), true)
}

/// The overlay kubeconfig (JSON is valid kubeconfig YAML; serde escapes every value).
pub fn overlay(context: &str, cluster: &str, user: &str, namespace: &str) -> String {
    let mut ctx = json!({ "cluster": cluster, "user": user });
    if !namespace.is_empty() {
        ctx["namespace"] = json!(namespace);
    }
    json!({
        "apiVersion": "v1",
        "kind": "Config",
        "current-context": context,
        "contexts": [{ "name": context, "context": ctx }],
    })
    .to_string()
}

const ZSHENV: &str = r#"[ -f "$HOME/.zshenv" ] && . "$HOME/.zshenv"
"#;
const ZPROFILE: &str = r#"[ -f "$HOME/.zprofile" ] && . "$HOME/.zprofile"
"#;
// From here on the user's files see their normal ZDOTDIR, so history, completion dumps and
// ~/.zlogin behave exactly as in their usual terminal.
const ZSHRC: &str = r#"ZDOTDIR="$HOME"
HISTFILE="$HOME/.zsh_history"
SHELL_SESSION_DIR="$HOME/.zsh_sessions"
[ -f "$HOME/.zshrc" ] && . "$HOME/.zshrc"
. "$KD_DIR/kd.sh"
"#;
const BASHRC: &str = r#"[ -f /etc/profile ] && . /etc/profile
if [ -f "$HOME/.bash_profile" ]; then . "$HOME/.bash_profile"
elif [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi
. "$KD_DIR/kd.sh"
"#;

fn write_file(p: &Path, body: &str) -> Result<(), String> {
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new()
        .write(true).create_new(true).mode(0o600)
        .open(p).map_err(|e| format!("{}: {e}", p.display()))?;
    f.write_all(body.as_bytes()).map_err(|e| e.to_string())
}

/// Create the private session directory with overlay, helpers and startup shims.
pub fn make_session(base: &Path, id: u64, overlay_json: &str, read_only: bool) -> Result<PathBuf, String> {
    use std::os::unix::fs::DirBuilderExt;
    let dir = base.join(format!("kubedeck-term-{}-{id}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir); // stale leftover from a crashed run with a reused pid
    std::fs::DirBuilder::new().mode(0o700).create(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let r = (|| {
        write_file(&dir.join("kubeconfig.json"), overlay_json)?;
        write_file(&dir.join("kd.sh"), KD_SH)?;
        write_file(&dir.join(".zshenv"), ZSHENV)?;
        write_file(&dir.join(".zprofile"), ZPROFILE)?;
        write_file(&dir.join(".zshrc"), ZSHRC)?;
        write_file(&dir.join("bashrc"), BASHRC)?;
        set_ro(&dir, read_only)
    })();
    if let Err(e) = r {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(e);
    }
    Ok(dir)
}

/// Mirror the app's read-only switch into a session (read live by kd.sh).
pub fn set_ro(dir: &Path, read_only: bool) -> Result<(), String> {
    let f = dir.join("ro");
    if read_only {
        if !f.exists() { write_file(&f, "")?; }
        Ok(())
    } else {
        match std::fs::remove_file(&f) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

/// Arguments for the shell process.
pub fn shell_args(dir: &Path, zsh: bool) -> Vec<String> {
    if zsh {
        vec!["-l".into(), "-i".into()]
    } else {
        vec!["--rcfile".into(), dir.join("bashrc").to_string_lossy().into_owned(), "-i".into()]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("kd-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn overlay_has_no_credentials_and_escapes_values() {
        let o = overlay("arn:aws:eks:us-west-2:1:cluster/prod", "c\"1", "u1", "payments");
        let v: serde_json::Value = serde_json::from_str(&o).unwrap();
        assert_eq!(v["current-context"], "arn:aws:eks:us-west-2:1:cluster/prod");
        assert_eq!(v["contexts"][0]["context"]["cluster"], "c\"1");
        assert_eq!(v["contexts"][0]["context"]["namespace"], "payments");
        assert!(v.get("users").is_none() && v.get("clusters").is_none());
        let none = overlay("c", "c", "u", "");
        assert!(!none.contains("namespace"));
    }

    #[test]
    fn session_dir_is_private_and_ro_toggles() {
        use std::os::unix::fs::PermissionsExt;
        let base = tmp("sess");
        let d = make_session(&base, 7, "{}", true).unwrap();
        assert_eq!(std::fs::metadata(&d).unwrap().permissions().mode() & 0o777, 0o700);
        assert!(d.join("ro").exists() && d.join("kd.sh").exists() && d.join(".zshrc").exists());
        set_ro(&d, false).unwrap();
        assert!(!d.join("ro").exists());
        set_ro(&d, false).unwrap(); // idempotent
        set_ro(&d, true).unwrap();
        set_ro(&d, true).unwrap();
        assert!(d.join("ro").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn unknown_shells_fall_back_to_zsh() {
        assert_eq!(pick_shell(Some("/tmp/evil")).0, PathBuf::from("/bin/zsh"));
        assert_eq!(pick_shell(None).0, PathBuf::from("/bin/zsh"));
        assert_eq!(pick_shell(Some("/bin/bash")), (PathBuf::from("/bin/bash"), false));
    }

    /// Run the guard in a real shell with stub kubectl/helm/k9s that print what they got.
    fn guard(shell: &str, read_only: bool, cmd: &str) -> String {
        let d = tmp(&format!("guard-{}-{}", shell.replace('/', "_"), read_only as u8));
        let bin = d.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        for b in ["kubectl", "helm", "k9s"] {
            let p = bin.join(b);
            std::fs::write(&p, format!("#!/bin/sh\necho RAN {b} \"$@\"\n")).unwrap();
            std::fs::set_permissions(&p, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        }
        std::fs::write(d.join("kd.sh"), KD_SH).unwrap();
        if read_only { std::fs::write(d.join("ro"), "").unwrap(); }
        let out = Command::new(shell)
            .arg("-c").arg(format!(". \"$KD_DIR/kd.sh\" >/dev/null; {cmd}"))
            .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
            .env("KD_DIR", &d).env("KD_KUBECONFIG", d.join("kubeconfig.json"))
            .output().unwrap();
        let _ = std::fs::remove_dir_all(&d);
        String::from_utf8_lossy(&out.stdout).into_owned() + &String::from_utf8_lossy(&out.stderr)
    }

    /// End to end through a real PTY and an interactive login shell, as `shell_start` runs it.
    /// Ignored by default: it loads the developer's own rc files. Run: cargo test -- --ignored
    #[test]
    #[ignore]
    fn pty_login_shell_is_pinned() {
        use std::io::Read;
        let base = tmp("pty");
        let real = base.join("real.yaml");
        std::fs::write(&real, "apiVersion: v1\nkind: Config\ncurrent-context: other\nclusters:\n- {name: c1, cluster: {server: 'https://127.0.0.1:1'}}\nusers:\n- {name: u1, user: {token: t}}\ncontexts:\n- {name: 'arn:aws:eks:us-west-2:1:cluster/prod', context: {cluster: c1, user: u1}}\n- {name: other, context: {cluster: c1, user: u1}}\n").unwrap();
        let dir = make_session(&base, 1, &overlay("arn:aws:eks:us-west-2:1:cluster/prod", "c1", "u1", "payments"), true).unwrap();
        let kc = std::env::join_paths([dir.join("kubeconfig.json"), real.clone()]).unwrap();
        let pair = portable_pty::native_pty_system().openpty(portable_pty::PtySize { rows: 40, cols: 200, pixel_width: 0, pixel_height: 0 }).unwrap();
        let (sh, zsh) = pick_shell(Some("/bin/zsh"));
        let mut cmd = portable_pty::CommandBuilder::new(&sh);
        cmd.args(shell_args(&dir, zsh));
        cmd.env("KD_DIR", &dir); cmd.env("KD_KUBECONFIG", &kc); cmd.env("KUBECONFIG", &kc); cmd.env("ZDOTDIR", &dir);
        cmd.env("TERM", "xterm-256color");
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut r = pair.master.try_clone_reader().unwrap();
        let mut w = pair.master.take_writer().unwrap();
        w.write_all(b"echo CTX=$(kubectl config current-context) NS=$(kubectl config view --minify -o jsonpath='{..namespace}'); kubectl delete ns x; exit\n").unwrap();
        let mut out = String::new();
        let mut buf = [0u8; 4096];
        while let Ok(n) = r.read(&mut buf) { if n == 0 { break; } out.push_str(&String::from_utf8_lossy(&buf[..n])); }
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&base);
        assert!(out.contains("CTX=arn:aws:eks:us-west-2:1:cluster/prod NS=payments"), "{out}");
        assert!(out.contains("KubeDeck read-only"), "{out}");
        assert!(out.contains("\u{1b}]0;\u{2388} prod:payments"), "tab title escape missing: {out}");
    }

    #[test]
    fn read_only_guard_in_zsh_and_bash() {
        for sh in ["/bin/zsh", "/bin/bash"] {
            if !Path::new(sh).is_file() { continue; }
            for ok in ["kubectl get pods -A", "kubectl -n prod logs -f api-1", "kubectl --context x describe node n1",
                       "kubectl rollout status deploy/api", "kubectl config set-context --current --namespace=web",
                       "kubectl auth can-i delete pods", "kubectl", "helm list -A", "helm -n x status app"] {
                assert!(guard(sh, true, ok).contains("RAN "), "{sh}: read-only must allow `{ok}`");
            }
            for bad in ["kubectl delete pod x", "kubectl -n prod delete pod x", "kubectl --context=x apply -f a.yaml",
                        "kubectl rollout restart deploy/api", "kubectl exec -it p -- sh", "kubectl scale deploy a --replicas=0",
                        "kubectl config set-credentials u", "kubectl edit cm x", "helm upgrade app ./chart", "helm -n x uninstall app"] {
                let o = guard(sh, true, bad);
                assert!(!o.contains("RAN ") && o.contains("read-only"), "{sh}: read-only must block `{bad}`, got {o:?}");
                assert!(guard(sh, false, bad).contains("RAN "), "{sh}: writable must allow `{bad}`");
            }
            assert!(guard(sh, true, "k9s").contains("RAN k9s --readonly"), "{sh}: k9s gets --readonly");
            assert_eq!(guard(sh, false, "k9s").trim(), "RAN k9s");
            assert!(guard(sh, true, "echo $KUBECONFIG").contains("kubeconfig.json"), "{sh}: KUBECONFIG pinned");
        }
    }
}

# KubeDeck smart terminal helpers. Sourced (by zsh or bash) AFTER the user's own rc files.
# Set by KubeDeck: KD_DIR (this session's private dir), KD_KUBECONFIG (overlay:real kubeconfig).
#
# * Pins every kubectl / helm / k9s in this shell to the cluster the tab was opened for.
#   The overlay kubeconfig holds only current-context + namespace (no credentials), and
#   `kubectl config use-context / set-context` inside this shell only ever edit the overlay.
# * Read-only guard: while "$KD_DIR/ro" exists (mirrors the header switch, live), commands
#   that change the cluster are refused. This is an accident guard, not a sandbox: it is
#   your own shell and `command kubectl` / full paths bypass it.

export KUBECONFIG="$KD_KUBECONFIG"
unalias kubectl k helm k9s 2>/dev/null

_kd_ro() { [ -e "$KD_DIR/ro" ]; }

# _kd_words N ARGS... -> the first N positional words of a kubectl/helm command line,
# skipping flags and the values of flags that take one (e.g. `-n prod delete pod x` -> "delete pod").
_kd_words() {
  local n="$1" skip=0 out="" c=0 a
  shift
  for a in "$@"; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$a" in
      --) break ;;
      --*=*) ;;
      -n|-l|-o|-c|-f|-s|--namespace|--context|--kube-context|--cluster|--user|--kubeconfig|--selector|--output|--server|--token|--as|--as-group|--request-timeout|--field-selector|--profile) skip=1 ;;
      -*) ;;
      *) out="${out:+$out }$a"; c=$((c + 1)); [ "$c" -ge "$n" ] && break ;;
    esac
  done
  printf '%s' "$out"
}

_kd_blocked() {
  printf '\033[31mKubeDeck read-only: "%s" was not run. Switch the header to Writable to make changes.\033[0m\n' "$*" >&2
  return 1
}

# Read-only allow-list for kubectl (first two words). Everything else is treated as a change.
_kd_kubectl_ok() {
  case "$1" in
    ""|get|get\ *|describe|describe\ *|logs|logs\ *|top|top\ *|explain|explain\ *) return 0 ;;
    api-resources*|api-versions*|version*|cluster-info|"cluster-info dump"|events|events\ *|diff|diff\ *) return 0 ;;
    wait|wait\ *|completion*|options*|plugin*|"auth can-i"|"auth whoami") return 0 ;;
    "rollout status"|"rollout history"|"config view"|"config current-context"|"config get-contexts") return 0 ;;
    "config get-clusters"|"config get-users"|"config use-context"|"config use"|"config set-context") return 0 ;;
    help|help\ *) return 0 ;;
  esac
  return 1
}

function kubectl {
  if _kd_ro && ! _kd_kubectl_ok "$(_kd_words 2 "$@")"; then
    _kd_blocked "kubectl $(_kd_words 2 "$@")"
    return 1
  fi
  command kubectl "$@"
}

function helm {
  if _kd_ro; then
    case "$(_kd_words 1 "$@")" in
      install|upgrade|uninstall|un|delete|del|rollback|test|push|registry|repo|plugin)
        _kd_blocked "helm $(_kd_words 1 "$@")"
        return 1 ;;
    esac
  fi
  command helm "$@"
}

function k9s {
  if _kd_ro; then command k9s --readonly "$@"; else command k9s "$@"; fi
}

alias k=kubectl

# ── context indicator: status line when context/namespace changes + live tab title ──
_kd_last=""
_kd_init=""
_kd_precmd() {
  local s c n col tag
  # Once, at the first prompt: re-pin in case a login file sourced after us (e.g. ~/.zlogin) changed it.
  if [ -z "$_kd_init" ]; then _kd_init=1; export KUBECONFIG="$KD_KUBECONFIG"; fi
  s=$(command kubectl config view --minify -o 'jsonpath={.current-context}|{.contexts[0].context.namespace}' 2>/dev/null)
  c=${s%%|*}
  n=${s#*|}
  [ -z "$n" ] && n=default
  case "$c" in arn:aws:eks:*) c=${c##*/} ;; esac
  printf '\033]0;\342\216\210 %s:%s\007' "$c" "$n"
  if [ "$s" != "$_kd_last" ]; then
    _kd_last="$s"
    col=36; tag=""
    case "$c" in *prod*|*PROD*|*Prod*|*prd*) col=31; tag=" [PRODUCTION]" ;; esac
    _kd_ro && tag="$tag [read-only]"
    printf '\033[1;%sm\342\216\210 %s\033[0m \033[33m%s\033[0m\033[2m%s\033[0m\n' "$col" "$c" "$n" "$tag"
  fi
}

if [ -n "$ZSH_VERSION" ]; then
  autoload -Uz add-zsh-hook 2>/dev/null && add-zsh-hook precmd _kd_precmd
  if typeset -f compdef >/dev/null 2>&1; then
    source <(command kubectl completion zsh 2>/dev/null) 2>/dev/null && compdef k=kubectl 2>/dev/null
  fi
else
  PROMPT_COMMAND="_kd_precmd${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
  if type _get_comp_words_by_ref >/dev/null 2>&1; then
    source <(command kubectl completion bash 2>/dev/null) 2>/dev/null && complete -o default -F __start_kubectl k
  fi
fi

printf '\033[2mKubeDeck terminal - kubectl, helm and k9s here are pinned to this cluster. `k` = kubectl.\033[0m\n'

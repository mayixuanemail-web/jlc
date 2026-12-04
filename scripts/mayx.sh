#!/usr/bin/env bash
set -euo pipefail

MAYX_HOST="${MAYX_HOST:-mayx}"
MAYX_REMOTE_DIR="${MAYX_REMOTE_DIR:-~/jlc}"
LOCAL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXCLUDE_FILE="$LOCAL_DIR/.mayxignore"

# Derive remote rsync subpath and remote bash directory expression safely.
case "$MAYX_REMOTE_DIR" in
  "~")
    REMOTE_RSYNC_BASE="."
    REMOTE_DIR_EXPR='$HOME'
    ;;
  "~/"*)
    REMOTE_RSYNC_BASE="${MAYX_REMOTE_DIR#\~/}"
    REMOTE_RSYNC_BASE="${REMOTE_RSYNC_BASE%/}"
    REMOTE_DIR_EXPR="\$HOME/$REMOTE_RSYNC_BASE"
    ;;
  /*)
    REMOTE_RSYNC_BASE="${MAYX_REMOTE_DIR%/}"
    REMOTE_DIR_EXPR="\"$REMOTE_RSYNC_BASE\""
    ;;
  *)
    REMOTE_RSYNC_BASE="${MAYX_REMOTE_DIR%/}"
    REMOTE_DIR_EXPR="\$HOME/$REMOTE_RSYNC_BASE"
    ;;
esac

die() {
  printf '[mayx.sh] ERROR: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: ./scripts/mayx.sh <command> [args...]

Commands:
  check                          Check Tailscale/SSH connectivity, mayx specs, toolchains, and sudo apt
  sync [--dry-run]               Sync local workspace to mayx:~/jlc via rsync (preserves remote .venv/node_modules)
  exec <cmd...>                  Execute command on mayx inside ~/jlc (without syncing first)
  run <cmd...>                   Sync workspace to mayx, then execute command inside ~/jlc
  pull [--force] <src> [dest]    Pull specific artifact/path from mayx:~/jlc back to local repo
  df                             Show disk usage on both local (2v2G) and mayx
  clean [--all]                  Clean uv/npm caches on mayx (--all also deletes remote .venv & node_modules)
  reset-ssh                      Close and remove SSH ControlMaster socket for mayx
  -h, --help                     Show this help message

Examples:
  ./scripts/mayx.sh check
  ./scripts/mayx.sh run "uv sync && uv run pytest"
  ./scripts/mayx.sh run "npm ci && npm run build"
  ./scripts/mayx.sh exec "sudo apt-get update && sudo apt-get install -y jq"
  ./scripts/mayx.sh pull dist/
EOF
}

reset_ssh_sockets() {
  ssh -O exit "$MAYX_HOST" >/dev/null 2>&1 || true
  local resolved_host
  resolved_host="$(ssh -G "$MAYX_HOST" 2>/dev/null | awk '$1 == "hostname" { print $2; exit }')"
  if [ -n "$resolved_host" ]; then
    rm -f "$HOME/.ssh/cm-"*"${resolved_host}"* 2>/dev/null || true
  fi
  rm -f "$HOME/.ssh/cm-${MAYX_HOST}@"* 2>/dev/null || true
}

ensure_online() {
  if ssh -o BatchMode=yes -o ConnectTimeout=8 "$MAYX_HOST" true >/dev/null 2>&1; then
    return 0
  fi

  # Retry once after clearing any stale ControlMaster socket.
  reset_ssh_sockets
  if ssh -o BatchMode=yes -o ConnectTimeout=8 "$MAYX_HOST" true >/dev/null 2>&1; then
    return 0
  fi

  cat >&2 <<EOF
[mayx.sh] ERROR: 无法连接远端算力节点 '$MAYX_HOST'。
[mayx.sh] 可能原因: mayx 已关机、休眠、切换至 Windows，或 Tailscale/SSH 未就绪。
[mayx.sh] FAIL-FAST: 严禁在本地 2v2G 环境降级执行依赖安装、构建、测试或服务！请先确认 mayx 在线后重试。
EOF
  exit 1
}

remote_bash() {
  local cmd="$1"
  local full_cmd payload
  full_cmd=$(
    cat <<EOF
export PATH="\$HOME/.local/bin:\$PATH"
if [ -f "\$HOME/.local/bin/env" ]; then
  . "\$HOME/.local/bin/env"
fi
mkdir -p $REMOTE_DIR_EXPR && cd $REMOTE_DIR_EXPR || exit 1
$cmd
EOF
  )
  payload="$(printf '%s\n' "$full_cmd" | base64 | tr -d '\n')"
  ssh -o BatchMode=yes "$MAYX_HOST" "bash -lc 'eval \"\$(printf %s $payload | base64 -d)\"'"
}

build_cmd_string() {
  if [ "$#" -eq 1 ]; then
    printf '%s' "$1"
    return 0
  fi
  local out="" arg
  for arg in "$@"; do
    out+="$(printf '%q ' "$arg")"
  done
  printf '%s' "${out% }"
}

validate_rel_path() {
  local path="$1"
  local label="$2"
  [ -n "$path" ] || die "$label 不能为空"
  case "$path" in
    /*) die "$label 必须是相对路径（禁止以 / 开头）: $path" ;;
  esac
  if [[ "$path" =~ (^|/)\.\.(/|$) ]]; then
    die "$label 禁止包含 '..' 路径穿越段: $path"
  fi
}

cmd_check() {
  ensure_online
  printf '=== Local (%s) ===\n' "$(hostname)"
  free -h | sed -n '1,3p'
  df -h /

  printf '\n=== Remote (%s) ===\n' "$MAYX_HOST"
  remote_bash '
echo "Host: $(hostname) ($(nproc) threads)"
free -h | sed -n "1,2p"
df -h /
echo "Workspace: $(pwd) ($(du -sh . 2>/dev/null | cut -f1))"
for tool in uv python3 node npm pnpm corepack git rsync jq rg tmux sqlite3; do
  if command -v "$tool" >/dev/null 2>&1; then
    if [ "$tool" = "tmux" ]; then
      ver=$("$tool" -V 2>/dev/null | sed -n "1p" || true)
    else
      ver=$("$tool" --version 2>/dev/null | sed -n "1p" || true)
    fi
    printf "  %-11s %s (%s)\n" "$tool:" "$(command -v "$tool")" "$ver"
  else
    printf "  %-11s MISSING\n" "$tool:"
  fi
done
if command -v xvfb-run >/dev/null 2>&1; then
  printf "  %-11s %s\n" "xvfb-run:" "$(command -v xvfb-run)"
else
  printf "  %-11s MISSING\n" "xvfb-run:"
fi
if command -v lceda-pro >/dev/null 2>&1; then
  eda_help=$(timeout 10 lceda-pro --help 2>/dev/null || true)
  eda_ver=$(printf "%s\n" "$eda_help" | sed -n "1p")
  printf "  %-11s %s (%s)\n" "lceda-pro:" "$(command -v lceda-pro)" "${eda_ver:-unknown}"
else
  printf "  %-11s MISSING\n" "lceda-pro:"
fi
if sudo -n apt-get --version >/dev/null 2>&1; then
  echo "sudo apt-get: OK"
else
  echo "sudo apt-get: FAILED"
fi
'
}

cmd_sync() {
  local -a extra_args=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dry-run|-n)
        extra_args+=("--dry-run" "-v")
        shift
        ;;
      *)
        die "sync 不支持的参数: $1"
        ;;
    esac
  done

  [ -f "$EXCLUDE_FILE" ] || die "缺少排除规则文件: $EXCLUDE_FILE"
  ensure_online

  rsync -az --delete --exclude-from="$EXCLUDE_FILE" \
    ${extra_args[@]+"${extra_args[@]}"} \
    "$LOCAL_DIR/" "$MAYX_HOST:$REMOTE_RSYNC_BASE/"
}

cmd_exec() {
  [ "$#" -ge 1 ] || die "exec 需要提供要执行的命令"
  ensure_online
  local cmd
  cmd="$(build_cmd_string "$@")"
  remote_bash "$cmd"
}

cmd_run() {
  [ "$#" -ge 1 ] || die "run 需要提供要执行的命令"
  cmd_sync
  local cmd
  cmd="$(build_cmd_string "$@")"
  remote_bash "$cmd"
}

cmd_pull() {
  local force=0
  local -a positional=()

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --force|-f)
        force=1
        shift
        ;;
      --)
        shift
        positional+=("$@")
        break
        ;;
      -*)
        die "pull 不支持的参数: $1"
        ;;
      *)
        positional+=("$1")
        shift
        ;;
    esac
  done

  [ "${#positional[@]}" -ge 1 ] && [ "${#positional[@]}" -le 2 ] || die "用法: ./scripts/mayx.sh pull [--force] <remote_rel_path> [local_rel_dest]"

  local raw_remote="${positional[0]}"
  local raw_local="${positional[1]:-$raw_remote}"

  local remote_rel="${raw_remote#./}"
  local local_rel="${raw_local#./}"
  local trailing_slash=0
  [[ "$raw_local" == */ ]] && trailing_slash=1

  validate_rel_path "$remote_rel" "remote_rel_path"
  validate_rel_path "$local_rel" "local_rel_dest"

  local remote_clean="${remote_rel%/}"
  [ -n "$remote_clean" ] || die "remote_rel_path 不能为根目录"

  if [ "$force" -ne 1 ]; then
    case "$remote_clean" in
      .|node_modules|node_modules/*|.venv|.venv/*|venv|venv/*|env|env/*|.git|.git/*)
        die "拒绝拉取 '$remote_clean' 以保护本地 9.6 GB 磁盘空间；如确需拉取请传 --force"
        ;;
    esac
  fi

  ensure_online

  local kind
  kind="$(remote_bash "if [ -d $(printf '%q' "$remote_clean") ]; then echo dir; elif [ -e $(printf '%q' "$remote_clean") ]; then echo file; else echo missing; fi")"

  case "$kind" in
    dir)
      local local_dest="$LOCAL_DIR/${local_rel%/}"
      mkdir -p "$local_dest"
      rsync -az "$MAYX_HOST:$REMOTE_RSYNC_BASE/$remote_clean/" "$local_dest/"
      ;;
    file)
      local local_dest="$LOCAL_DIR/${local_rel%/}"
      if [ "$trailing_slash" -eq 1 ] || [ -d "$local_dest" ]; then
        mkdir -p "$local_dest"
        rsync -az "$MAYX_HOST:$REMOTE_RSYNC_BASE/$remote_clean" "$local_dest/"
      else
        mkdir -p "$(dirname "$local_dest")"
        rsync -az "$MAYX_HOST:$REMOTE_RSYNC_BASE/$remote_clean" "$local_dest"
      fi
      ;;
    *)
      die "远端路径不存在: $MAYX_REMOTE_DIR/$remote_clean"
      ;;
  esac
}

cmd_df() {
  ensure_online
  printf '=== Local (%s) ===\n' "$(hostname)"
  df -h /

  printf '\n=== Remote (%s) ===\n' "$MAYX_HOST"
  remote_bash '
df -h /
echo "--- Directory Sizes ---"
for p in "$PWD" "$HOME/.cache/uv" "$HOME/.npm"; do
  if [ -e "$p" ]; then
    du -sh "$p" 2>/dev/null || true
  fi
done
'
}

cmd_clean() {
  local clean_all=0
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --all)
        clean_all=1
        shift
        ;;
      *)
        die "clean 不支持的参数: $1"
        ;;
    esac
  done

  ensure_online
  remote_bash "
if command -v uv >/dev/null 2>&1; then
  echo '[mayx] Cleaning uv cache...'
  uv cache clean || true
fi
if command -v npm >/dev/null 2>&1; then
  echo '[mayx] Cleaning npm cache...'
  npm cache clean --force || true
fi
if [ '$clean_all' -eq 1 ]; then
  echo '[mayx] Removing remote .venv and node_modules...'
  rm -rf .venv node_modules
fi
echo '--- Remote Disk After Clean ---'
df -h /
"
}

main() {
  [ "$#" -ge 1 ] || {
    usage
    exit 1
  }

  local subcmd="$1"
  shift
  case "$subcmd" in
    check)     cmd_check "$@" ;;
    sync)      cmd_sync "$@" ;;
    exec)      cmd_exec "$@" ;;
    run)       cmd_run "$@" ;;
    pull)      cmd_pull "$@" ;;
    df)        cmd_df "$@" ;;
    clean)     cmd_clean "$@" ;;
    reset-ssh)
      reset_ssh_sockets
      printf '[mayx.sh] SSH ControlMaster sockets cleared for %s.\n' "$MAYX_HOST"
      ;;
    -h|--help|help)
      usage
      ;;
    *)
      printf '[mayx.sh] ERROR: 未知子命令: %s\n\n' "$subcmd" >&2
      usage >&2
      exit 1
      ;;
  esac
}

main "$@"

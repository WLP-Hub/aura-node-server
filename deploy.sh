#!/usr/bin/env bash
# ==============================================================================
# AURA NODE Server 双模式自愈部署脚本
# 支持：
#   1) Docker Compose 部署（推荐，强隔离 + 自动持久化 ./data）
#   2) Linux 本地 systemd 部署（低内存 ≥ 256MB，自动安装/检测 Node 22）
#   3) 环境自检、日志查看、一键备份、卸载/重启
# ==============================================================================
set -Eeuo pipefail

APP_NAME="aura-node-server"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$APP_DIR/.env"
DATA_DIR="$APP_DIR/data"
SERVICE_FILE="/etc/systemd/system/${APP_NAME}.service"

# ---------- 彩色日志 ----------
c_info()  { printf "\033[36m[INFO]\033[0m %s\n" "$*"; }
c_ok()    { printf "\033[32m[ OK ]\033[0m %s\n" "$*"; }
c_warn()  { printf "\033[33m[WARN]\033[0m %s\n" "$*"; }
c_err()   { printf "\033[31m[ERR ]\033[0m %s\n" "$*" >&2; }

on_error() {
  local line="$1"
  c_err "部署在第 ${line} 行中断。请查看上方报错，或重新运行本脚本自动修复。"
}
trap 'on_error $LINENO' ERR

has_cmd() { command -v "$1" >/dev/null 2>&1; }

need_sudo() {
  if [ "$(id -u)" -eq 0 ]; then
    echo ""
  elif has_cmd sudo; then
    echo "sudo"
  else
    c_err "当前非 root 用户且未安装 sudo，请切换 root 执行。"
    exit 1
  fi
}

gen_hex() {
  if has_cmd openssl; then
    openssl rand -hex "$1"
  else
    head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

ensure_dirs() {
  mkdir -p "$DATA_DIR/db" "$DATA_DIR/uploads" "$DATA_DIR/logs" "$DATA_DIR/backups"
  chmod -R u+rwX,go+rX "$DATA_DIR" || true
}

ensure_env() {
  if [ -f "$ENV_FILE" ]; then
    c_info "检测到已有 .env，保留现有配置。"
  else
    c_info "首次部署：正在生成安全的 .env 配置文件..."
    local secret admin_pwd port_val
    secret="$(gen_hex 32)"
    admin_pwd="$(gen_hex 6)"
    read -rp "请输入服务监听端口 [默认 3000]: " port_val
    port_val="${port_val:-3000}"

    cat > "$ENV_FILE" <<EOF
HOST=0.0.0.0
PORT=${port_val}
NODE_ENV=production
DATA_DIR=./data
TRUST_PROXY=0
COOKIE_SECURE=0
SESSION_SECRET=${secret}
ADMIN_USER=admin
ADMIN_PASSWORD=${admin_pwd}
MAX_BODY_MB=12
MAX_UPLOAD_MB=10
LOG_RETENTION_DAYS=30
EOF
    chmod 600 "$ENV_FILE"
    c_ok "已生成 .env"
    c_warn "默认管理员账号：admin   初始密码：${admin_pwd}（请登录后立即在后台修改密码）"
  fi
}

get_env_val() {
  local key="$1" def="$2"
  if [ -f "$ENV_FILE" ]; then
    local val
    val="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d'=' -f2- || true)"
    [ -n "$val" ] && echo "$val" && return
  fi
  echo "$def"
}

check_port_conflict() {
  local port="$1"
  if has_cmd ss && ss -tlnp 2>/dev/null | grep -q ":${port} "; then
    c_warn "检测到端口 ${port} 已被占用："
    ss -tlnp 2>/dev/null | grep ":${port} " || true
    read -rp "是否尝试继续（例如覆盖升级旧实例）？[Y/n]: " ans
    if [[ "${ans:-Y}" =~ ^[Nn]$ ]]; then
      c_err "已取消。请修改 .env 中的 PORT 后重试。"
      exit 1
    fi
  fi
}

health_wait() {
  local port="$1" max_tries=25 i=1
  c_info "等待服务健康检查就绪 (http://127.0.0.1:${port}/api/health)..."
  while [ "$i" -le "$max_tries" ]; do
    if curl -fsS "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1; then
      c_ok "健康检查通过！服务已正常运行。"
      c_ok "前台地址: http://服务器IP:${port}/"
      c_ok "管理后台: http://服务器IP:${port}/admin/"
      return 0
    fi
    sleep 1
    i=$((i + 1))
  done
  c_warn "暂未在 ${max_tries}s 内收到健康响应，请查看日志排查。"
  return 1
}

# ---------- Node 22 自动检测与安装 ----------
ensure_node22() {
  local major=0
  if has_cmd node; then
    major="$(node -v | sed 's/^v//' | cut -d'.' -f1)"
  fi
  if [ "$major" -ge 22 ]; then
    c_ok "Node.js 版本满足要求: $(node -v)"
    return 0
  fi
  c_warn "未检测到 Node.js >= 22（当前: $(command -v node >/dev/null 2>&1 && node -v || echo 未安装)），准备自动安装..."
  local SUDO; SUDO="$(need_sudo)"
  if has_cmd apt-get; then
    $SUDO apt-get update -y
    $SUDO apt-get install -y ca-certificates curl gnupg
    curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO -E bash -
    $SUDO apt-get install -y nodejs
  elif has_cmd dnf; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | $SUDO bash -
    $SUDO dnf install -y nodejs
  elif has_cmd yum; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | $SUDO bash -
    $SUDO yum install -y nodejs
  else
    c_err "未识别的包管理器，请手动安装 Node.js >= 22.5.0 后重新运行。"
    exit 1
  fi
  c_ok "Node.js 安装完成: $(node -v)"
}

# ---------- Docker 自动检测与安装 ----------
ensure_docker() {
  if has_cmd docker && docker compose version >/dev/null 2>&1; then
    c_ok "Docker 与 Compose 已就绪: $(docker --version)"
    return 0
  fi
  local SUDO; SUDO="$(need_sudo)"
  c_warn "未检测到 Docker 或 Docker Compose 插件，准备自动安装..."
  if has_cmd curl; then
    curl -fsSL https://get.docker.com | $SUDO sh
    $SUDO systemctl enable --now docker || true
  else
    c_err "缺少 curl，请先安装 curl 或手动安装 Docker。"
    exit 1
  fi
  c_ok "Docker 安装完成: $(docker --version)"
}

# ---------- 模式 1：Docker Compose 部署 ----------
deploy_docker() {
  c_info "=== 开始 Docker Compose 部署 ==="
  ensure_docker
  ensure_env
  ensure_dirs
  local port; port="$(get_env_val PORT 3000)"

  # 确保容器内 node(uid 1000) 对 ./data 有写权限
  if [ "$(id -u)" -eq 0 ]; then
    chown -R 1000:1000 "$DATA_DIR" || true
  fi

  cd "$APP_DIR"
  docker compose up -d --build --remove-orphans
  health_wait "$port" || docker compose logs --tail=40
}

# ---------- 模式 2：Linux 本地 systemd 部署 ----------
deploy_local() {
  c_info "=== 开始 Linux 本地 (systemd) 部署 ==="
  ensure_node22
  ensure_env
  ensure_dirs
  local port node_bin SUDO
  port="$(get_env_val PORT 3000)"
  node_bin="$(command -v node)"
  SUDO="$(need_sudo)"

  # 语法自检
  c_info "执行代码语法自检..."
  cd "$APP_DIR"
  npm run check

  check_port_conflict "$port"

  c_info "写入 systemd 服务文件: $SERVICE_FILE"
  $SUDO tee "$SERVICE_FILE" >/dev/null <<EOF
[Unit]
Description=AURA NODE Server (Full-stack Blog & AIOps Portal)
After=network.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=${node_bin} --experimental-sqlite src/server.mjs
Restart=always
RestartSec=3
StandardOutput=append:${DATA_DIR}/logs/systemd-out.log
StandardError=append:${DATA_DIR}/logs/systemd-err.log

[Install]
WantedBy=multi-user.target
EOF

  $SUDO systemctl daemon-reload
  $SUDO systemctl enable --now "$APP_NAME"
  $SUDO systemctl restart "$APP_NAME"
  health_wait "$port" || $SUDO journalctl -u "$APP_NAME" -n 40 --no-pager
}

# ---------- 备份数据目录 ----------
backup_data() {
  ensure_dirs
  local ts target
  ts="$(date +%Y%m%d-%H%M%S)"
  target="$DATA_DIR/backups/aura-full-${ts}.tar.gz"
  tar -czf "$target" -C "$APP_DIR" --exclude="data/backups" data .env 2>/dev/null || tar -czf "$target" -C "$APP_DIR" --exclude="data/backups" data
  c_ok "已创建全量持久化备份: $target"
}

# ---------- 交互菜单 ----------
show_menu() {
  echo ""
  echo "=============================================="
  echo "   AURA NODE Server · 双模式自愈部署工具"
  echo "=============================================="
  echo "  1) Docker Compose 部署（推荐，持久化 ./data）"
  echo "  2) Linux 本地 systemd 部署（极简低内存）"
  echo "  3) 一键创建全量数据备份 (.tar.gz)"
  echo "  4) 查看运行状态与最近日志"
  echo "  5) 退出"
  echo "=============================================="
  read -rp "请选择操作 [1-5]: " choice
  case "$choice" in
    1) deploy_docker ;;
    2) deploy_local ;;
    3) backup_data ;;
    4)
      if [ -f "$SERVICE_FILE" ]; then
        systemctl status "$APP_NAME" --no-pager || true
      fi
      if has_cmd docker && docker ps -a --format '{{.Names}}' | grep -q "^${APP_NAME}$"; then
        docker compose -f "$APP_DIR/docker-compose.yml" logs --tail=50
      fi
      ;;
    5) exit 0 ;;
    *) c_warn "无效选择"; exit 1 ;;
  esac
}

case "${1:-menu}" in
  docker) deploy_docker ;;
  local)  deploy_local ;;
  backup) backup_data ;;
  menu|*) show_menu ;;
esac

#!/usr/bin/env bash
# ==============================================================================
# AURA NODE Server 日常运维脚本（ops.sh）
# 用法：
#   ./ops.sh health     # 检查健康状态 /api/health
#   ./ops.sh status     # 查看服务运行状态（Docker / systemd）
#   ./ops.sh metrics    # 查看 Prometheus /metrics 实时指标
#   ./ops.sh zabbix     # 查看 Zabbix /api/zabbix JSON 指标
#   ./ops.sh logs       # 实时跟踪最近日志
#   ./ops.sh backup     # 立即打包全量持久化备份 (.tar.gz)
#   ./ops.sh restart    # 安全重启服务
#   ./ops.sh mon-up     # 启动 Prometheus + Grafana 监控栈
#   ./ops.sh mon-down   # 停止 Prometheus + Grafana 监控栈
# ==============================================================================
set -Eeuo pipefail

APP_NAME="aura-node-server"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$APP_DIR/.env"

get_port() {
  if [ -f "$ENV_FILE" ]; then
    local p; p="$(grep -E '^PORT=' "$ENV_FILE" | tail -n 1 | cut -d'=' -f2- || true)"
    [ -n "$p" ] && echo "$p" && return
  fi
  echo "3000"
}

PORT="$(get_port)"
BASE="http://127.0.0.1:${PORT}"

case "${1:-status}" in
  health)
    curl -fsS "${BASE}/api/health" && echo ""
    ;;
  metrics)
    curl -fsS "${BASE}/metrics"
    ;;
  zabbix)
    curl -fsS "${BASE}/api/zabbix" && echo ""
    ;;
  status)
    if command -v docker >/dev/null 2>&1 && docker ps -a --format '{{.Names}}' | grep -q "^${APP_NAME}$"; then
      docker compose -f "$APP_DIR/docker-compose.yml" ps
    elif [ -f "/etc/systemd/system/${APP_NAME}.service" ]; then
      systemctl status "$APP_NAME" --no-pager
    else
      echo "未检测到运行中的 Docker 或 systemd 服务，尝试探测端口 ${PORT}..."
      curl -fsS "${BASE}/api/health" && echo "" || echo "端口 ${PORT} 未响应"
    fi
    ;;
  logs)
    if command -v docker >/dev/null 2>&1 && docker ps -a --format '{{.Names}}' | grep -q "^${APP_NAME}$"; then
      docker compose -f "$APP_DIR/docker-compose.yml" logs -f --tail=100
    else
      journalctl -u "$APP_NAME" -f -n 100
    fi
    ;;
  backup)
    bash "$APP_DIR/deploy.sh" backup
    ;;
  restart)
    if command -v docker >/dev/null 2>&1 && docker ps -a --format '{{.Names}}' | grep -q "^${APP_NAME}$"; then
      docker compose -f "$APP_DIR/docker-compose.yml" restart
    else
      systemctl restart "$APP_NAME"
    fi
    sleep 2
    curl -fsS "${BASE}/api/health" && echo " -> 重启成功"
    ;;
  mon-up)
    docker compose -f "$APP_DIR/monitoring/docker-compose.monitoring.yml" up -d
    echo "Prometheus: http://127.0.0.1:9090"
    echo "Grafana:    http://127.0.0.1:3001 (默认 admin / admin123456)"
    ;;
  mon-down)
    docker compose -f "$APP_DIR/monitoring/docker-compose.monitoring.yml" down
    ;;
  *)
    echo "用法: $0 {health|status|metrics|zabbix|logs|backup|restart|mon-up|mon-down}"
    exit 1
    ;;
esac

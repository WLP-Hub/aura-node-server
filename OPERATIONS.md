# 运维与二次开发手册（OPERATIONS.md）

## 一、日常运维与 AI 运维副驾驶

1. **对话式 AIOps 终端**：登录后台 `/admin/` 进入 **「🤖 AI 运维」**，支持多轮追问系统健康、异常 IP 与排查命令；未填写外部 API Key 时自动以 **离线规则巡检** 兜底。
2. **定时巡检日报**：在 **「⚙️ 站点设置 -> 定时巡检与自动备份」** 开启每日巡检并设定发送小时（0–23 点），系统将自动写入 `ai_reports` 并推送到飞书/企微/钉钉 Webhook。
3. **读者热门问答分析**：后台「AI 运维」底部展示 `/qa/` 中读者最常问的 Top 20 问题，辅助规划后续博客选题。
4. **可控运维动作**（每次均需二次确认并记录 `audit_logs`）：
   - 创建数据库快照备份 / 一键从快照恢复（恢复前自动创建 `pre-restore-*.db` 安全快照）
   - 清理过期日志 / 临时封禁可疑 IP / 测试 Webhook 告警

## 二、安全体检与内容巡检

1. **安全审计与健康评分**（后台「**🛡 安全体检**」）：
   - 自动评估 2FA（TOTP）、HTTPS/Secure Cookie、评论算术验证码、7 天内备份、异常流量告警规则、在线 AI 连接、远程 S3 备份等 7 项指标，给出 0–100 分与修复指引。
2. **死链与孤儿图片巡检**：
   - 自动比对文章中引用的 `/uploads/` 路径与磁盘文件，发现缺失图片与未引用孤儿图片后支持一键安全清理。
3. **旧文 SEO 体检**：
   - 自动检测缺摘要、缺标签、标题/正文过短的已发布文章，支持一键回填建议摘要与标签。
4. **异常流量自动告警规则**（后台「**📜 日志与告警**」）：
   - 支持监控单 IP 高频请求（`ip_rpm`）、404 暴刷扫描（`status_404_count`）、全局 5xx 峰值（`status_5xx_count`），命中后触发 Webhook 告警并可选自动临时封禁。

## 三、日志、备份与恢复策略

- 系统每小时自动清理超过 `LOG_RETENTION_DAYS`（默认 30 天）的历史访问与审计日志；每日 03:00 自动创建快照并保留最新 `ops.autoBackupKeep` 份。
- 可在后台导出访问日志与审计日志（CSV / JSON），或将任意快照一键上传至 S3/OSS/COS/R2/MinIO。
- 建议配置服务器 `crontab` 每周执行一次全量归档备份：

```cron
0 3 * * 0 cd /opt/aura-node-server && ./deploy.sh backup >> /var/log/aura-backup.log 2>&1
```

## 四、监控接入（Prometheus + Grafana + Zabbix）

项目内置两个原生监控端点（可选通过 `.env` 的 `METRICS_TOKEN` 保护）：
- **`GET /metrics`**：标准 Prometheus 暴露格式，配套 `monitoring/prometheus.yml`、`monitoring/grafana-dashboard.json` 与 `monitoring/docker-compose.monitoring.yml`。
- **`GET /api/zabbix`**：扁平 JSON 指标端点，配套 `monitoring/zabbix-template.md` 指南供 Zabbix HTTP Agent + JSONPath 采集。

快速拉起 **Prometheus + Grafana + cAdvisor（容器监控）+ Node Exporter（主机监控）** 全套监控栈（已放开 `9090` / `3001` / `8081` / `9100` 端口监听，支持在后台 **「📊 概览 -> 监控运维中心」** 实时查看绿/灰灯并一键跳转）：
```bash
./ops.sh mon-up
# Prometheus:    http://<服务器IP>:9090
# Grafana:       http://<服务器IP>:3001 (默认 admin / admin123456)
# cAdvisor 容器: http://<服务器IP>:8081
# Node Exporter: http://<服务器IP>:9100/metrics
```

## 五、常用运维脚本与命令（`ops.sh`）

```bash
./ops.sh health    # 健康检查 /api/health
./ops.sh status    # 查看 Docker / systemd 运行状态
./ops.sh metrics   # 实时输出 Prometheus /metrics 指标
./ops.sh zabbix    # 实时输出 Zabbix /api/zabbix JSON 指标
./ops.sh logs      # 实时跟踪日志
./ops.sh backup    # 一键打包全量持久化备份 (.tar.gz)
./ops.sh restart   # 安全重启并验证健康状态
./ops.sh mon-up    # 启动 Prometheus + Grafana 监控栈
./ops.sh mon-down  # 停止监控栈
```

## 六、常用管理命令

| 操作 | Docker Compose | Linux systemd |
|---|---|---|
| 查看状态 | `docker compose ps` | `systemctl status aura-node-server` |
| 查看日志 | `docker compose logs -f --tail=100` | `journalctl -u aura-node-server -f` |
| 重启服务 | `docker compose restart` | `systemctl restart aura-node-server` |
| 升级代码 | `git pull && docker compose up -d --build` | `git pull && npm run check && systemctl restart aura-node-server` |

## 五、未来演进路线

当前采用分层架构（`db.mjs` 数据访问层 → `services/` 业务、审计、S3 与 AI 层 → `server.mjs` 路由与 SSR 层）。当未来需要多实例高可用或向量检索时，仅需替换 `src/db.mjs` 为 PostgreSQL 适配器并将 `runKnowledgeQA` 切换为 `pgvector` 检索，上层业务与后台界面无需推倒重写。

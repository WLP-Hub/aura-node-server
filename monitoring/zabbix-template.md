# Zabbix 6.x / 7.x 接入指南

AURA NODE Server 内置 **`GET /api/zabbix`** HTTP Agent JSON 指标端点（可选通过环境变量 `METRICS_TOKEN` 使用 `?token=...` 或 `Authorization: Bearer ...` 鉴权）。

## 1. 创建主 HTTP Agent 监控项
- **名称**：`AURA NODE raw metrics`
- **类型**：`HTTP agent`
- **键值**：`aura.raw.metrics`
- **URL**：`http://<服务器IP>:3000/api/zabbix`
- **更新间隔**：`30s`
- **信息类型**：`文本`

返回示例：
```json
{
  "up": 1,
  "uptime_seconds": 3600,
  "memory_rss_bytes": 62914560,
  "memory_used_percent": 32.5,
  "cpu_load_1m": 0.18,
  "db_size_bytes": 245760,
  "posts_published": 12,
  "today_pv": 480,
  "today_errors": 3,
  "blocked_ips": 1
}
```

## 2. 创建相关监控项（Dependent item + JSONPath）

| 监控项名称 | 键值 | JSONPath |
|---|---|---|
| 服务存活 | `aura.up` | `$.up` |
| 今日 PV | `aura.today_pv` | `$.today_pv` |
| 今日错误数 | `aura.today_errors` | `$.today_errors` |
| Node 内存 RSS | `aura.memory_rss` | `$.memory_rss_bytes` |
| 内存使用率 (%) | `aura.memory_pct` | `$.memory_used_percent` |
| CPU 1m 负载 | `aura.cpu_load_1m` | `$.cpu_load_1m` |
| DB 体积 (Bytes) | `aura.db_size` | `$.db_size_bytes` |
| 封禁 IP 数 | `aura.blocked_ips` | `$.blocked_ips` |

## 3. 推荐触发器（Triggers）
- **服务不可用（Disaster）**：`last(/AURA/aura.up)<>1 or nodata(/AURA/aura.up,120)=1`
- **错误请求飙升（Warning）**：`last(/AURA/aura.today_errors)>50`
- **内存占用过高（Average）**：`avg(/AURA/aura.memory_pct,5m)>85`

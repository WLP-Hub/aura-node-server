# Prometheus + Grafana + Zabbix 监控实战教程（AURA NODE Server）

本教程面向刚接触监控的新手，结合已经部署在 **`10.0.0.112`** 的 **AURA NODE Server**，带你用最少步骤看懂并会用 **Prometheus（采数据+查数据）**、**Grafana（看图表）** 和 **Zabbix（企业级告警）**。

---

## 一、先理清三者分工（1 分钟看懂）

| 组件 | 作用（打比方） | 访问地址 | 默认账号密码 |
|---|---|---|---|
| **AURA NODE `/metrics`** | 应用自带的“体温计”，暴露实时指标 | `http://10.0.0.112:3000/metrics` | 无需登录（可选 `METRICS_TOKEN`） |
| **Node Exporter** | 服务器宿主机“体温计”（CPU/内存/磁盘） | `http://10.0.0.112:9100/metrics` | 无需登录 |
| **容器监控（`container-exporter.mjs`）** | 零外部镜像依赖，只读采集 Docker 容器 CPU/内存/网络 + 中文实时看板 | `http://10.0.0.112:8081/` | 无需登录 |
| **Prometheus** | “数据仓库 + 闹钟”，每 15 秒去拉一次数据 | `http://10.0.0.112:9090` | 无需登录 |
| **Grafana** | “大屏画师”，把 Prometheus 里的数据画成漂亮图表 | `http://10.0.0.112:3001` | `admin` / `admin123456` |
| **Zabbix** | “企业值班员”，通过 `/api/zabbix` JSON 采集并告警 | `http://10.0.0.112:3000/api/zabbix` | 取决于你的 Zabbix 服务 |

---

## 二、日常启动 / 停止 / 检查命令

SSH 登录虚拟机 `10.0.0.112` 后，进入项目目录：

```bash
cd /opt/aura-node-server

# 一键启动监控栈（Prometheus + Grafana + Node Exporter）
./ops.sh mon-up

# 查看容器状态
docker compose -f monitoring/docker-compose.monitoring.yml ps

# 查看 Prometheus 原始指标输出
./ops.sh metrics

# 查看 Zabbix JSON 指标输出
./ops.sh zabbix

# 停止监控栈
./ops.sh mon-down
```

---

## 三、Prometheus 上手操作

### 1. 检查有没有成功采到数据
打开浏览器访问：`http://10.0.0.112:9090/targets`
- **`aura-node-server`** 显示绿色 `UP` → 应用指标正常采集
- **`node-exporter`** 显示绿色 `UP` → 宿主机指标正常采集

### 2. 用 PromQL 查询曲线
点击顶部 **Graph**，粘贴下面任意一条表达式，点击 **Execute**，再切换到 **Graph** 标签即可看到曲线：

```promql
# 1. 服务是否存活（1=正常）
aura_up

# 2. 今日访问量 PV
aura_today_pv

# 3. 今日错误率（%）
(aura_today_errors / clamp_min(aura_today_pv, 1)) * 100

# 4. AURA NODE 进程内存占用（MB）
aura_process_resident_memory_bytes / 1024 / 1024

# 5. 宿主机 CPU 使用率（%）
100 - (avg by(instance)(rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)

# 6. 宿主机根分区磁盘使用率（%）
(1 - node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"}) * 100
```

> 小技巧：在网站后台或前台多刷新几次，或者跑一遍模拟访问脚本，再回 Prometheus 点 Execute，就能立刻看到数值跳动。

---

## 四、Grafana 上手操作

### 1. 登录并打开已导入的看板
1. 打开：`http://10.0.0.112:3001/d/aura-node-overview/af15993`
2. 账号 **`admin`**，密码 **`admin123456`**（首次提示改密码可先点 **Skip**）。
3. 数据源（Prometheus）和看板已为你自动配置完成，直接就能看到曲线。

### 2. 常用 3 个界面操作
- **切换时间范围**：右上角时间选择器（推荐选 `Last 15 minutes` 或 `Last 1 hour`）。
- **自动刷新**：时间选择器右侧下拉选择 `15s` 或 `30s`，看板会自动跳动。
- **添加/修改图表**：点击看板右上角 **Edit** → **Add visualization** → 选 `Prometheus` 数据源 → 输入上面的 PromQL → 右上角 **Save dashboard**。

### 3. 如果在新服务器重新部署，怎么手动导入？
1. 左侧菜单 **Connections -> Data sources -> Add data source -> Prometheus**
2. URL 填写：`http://prometheus:9090` → **Save & test**
3. 左侧菜单 **Dashboards -> New -> Import** → 上传项目里的 `monitoring/grafana-dashboard.json` → 选择刚建的 Prometheus 数据源 → **Import**。

---

## 五、Zabbix 接入简明步骤

详见 [zabbix-template.md](./zabbix-template.md)：
1. 在 Zabbix 新建主监控项，类型选 **`HTTP agent`**，URL 填 `http://10.0.0.112:3000/api/zabbix`，间隔 `30s`，信息类型选 `文本`。
2. 在该主监控项下创建 **相关监控项（Dependent item）**，Preprocessing 选 **JSONPath**，例如 `$.up`、`$.today_pv`、`$.memory_used_percent`、`$.db_size_bytes`。
3. 添加触发器：
   - 服务宕机：`last(/AURA/aura.up)<>1 or nodata(/AURA/aura.up,120)=1`
   - 内存过高：`avg(/AURA/aura.memory_pct,5m)>85`

---

## 六、常见问题排查

| 现象 | 排查方式 |
|---|---|
| Grafana 面板显示 `No data` | 先看 `http://10.0.0.112:9090/targets` 是否为 `UP`，再把 Grafana 右上角时间范围调到 `Last 15 minutes` |
| Prometheus Target 显示 `DOWN` | 确认 `aura-node-server` 容器在运行，且能访问 `http://10.0.0.112:3000/metrics` |
| 宿主机/镜像拉取 `gcr.io` 失败 | 国内网络常见限制；`prom/prometheus`、`grafana/grafana`、`prom/node-exporter` 可正常工作，容器监控如被镜像源拦截可在白名单或内网 Harbor 托管 `cadvisor` 镜像 |
| 忘记 Grafana 密码 | 在服务器执行：`docker exec -it aura-grafana grafana cli admin reset-admin-password 新密码` |

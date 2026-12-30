# 技术细节文档（DETAILS.md）

## 一、环境变量清单（`.env`）

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `HOST` | `0.0.0.0` | 服务监听地址 |
| `PORT` | `3000` | 服务监听端口 |
| `NODE_ENV` | `production` | 运行环境标识 |
| `DATA_DIR` | `./data` | 持久化根目录（db / uploads / logs / backups） |
| `TRUST_PROXY` | `0` | 经过 Nginx/Caddy/CF 反代时设为 `1` 以正确读取真实 IP |
| `COOKIE_SECURE` | `0` | 启用 HTTPS 后设为 `1` |
| `SESSION_SECRET` | 随机生成 | 会话签名、私密文章解锁与验证码 HMAC 密钥 |
| `ADMIN_USER` | `admin` | 首次启动初始管理员账号 |
| `ADMIN_PASSWORD` | 自动生成 | 首次启动初始管理员密码 |
| `METRICS_TOKEN` | 空（不鉴权） | 可选：保护 `/metrics` 与 `/api/zabbix` 的 Bearer/Query Token |
| `MAX_BODY_MB` | `12` | 请求体大小上限（MB） |
| `MAX_UPLOAD_MB` | `10` | 单张图片上传上限（MB） |
| `LOG_RETENTION_DAYS` | `30` | 自动清理访问/审计日志的保留天数 |

## 二、核心路由与 API 速查表

### 前台 SSR 与公共端点
- `GET /` — 首页（支持 `?q=`、`?cat=`、`?tag=`、`?page=`）
- `GET/POST /blog/:slug/`（兼容 `/posts/:slug`）— 文章详情、私密解锁、TOC、分享海报、护眼/字号/宽屏、楼中楼评论
- `GET /series/`、`/series/:slug/` — 专栏列表与 Book/Wiki 文档阅读模式
- `GET /archive/`、`/links/`、`/guestbook/`、`/nav/`（动态主机映射书签导航）、`/tools/`（5 大模块纯本地 SRE 工具箱 + 深色终端语法高亮）、`/qa/`、`/about/`
- `GET /p/:slug/` — 自定义独立单页（CMS）
- `GET /go/:code` — 短链 302 跳转并累加点击数
- `GET /rss.xml`、`/sitemap.xml`、`/sw.js`、`/manifest.webmanifest`
- `GET /api/health`、`GET /metrics`、`GET /api/zabbix`
- `GET /api/search?q=`、`GET /api/captcha`
- `POST /api/posts/:slug/like`、`/favorite`、`/comments`
- `POST /api/links/apply`、`/api/guestbook`、`/api/ai/qa`

### 后台管理 API（`/api/admin/*`，均需管理员会话 Cookie）
- **概览与监控**：`GET /overview`、`GET /status`、`GET /stats`、`GET /monitoring/probe`、`POST /monitoring/start`、`POST /monitoring/stop`
- **容器/镜像/卷/网络管理（经 `container-exporter` 受控代理）**：`GET /containers`、`GET /containers/:id/inspect`（敏感变量自动脱敏）、`POST /containers/:id/(start|stop|restart)`、`DELETE /containers/:id`（仅限已停止非主容器）、`GET /containers/:id/logs`、`GET /images`、`POST /images/prune`、`GET /volumes`、`POST /volumes/prune`、`GET /networks`
- **服务拨测 / 迁移包 / 堡垒机（JumpServer 4A 风格 + WebSSH）**：`GET/POST/DELETE /monitors`、`POST /monitors/check-all`、`GET /export/bundle`、`GET/POST/DELETE /hosts`（支持 `group_name` 分组）、`GET /bastion/key`、`POST /bastion/key/generate`、`POST /bastion/probe`、`POST /bastion/probe-all`、`GET/POST/PATCH/DELETE /bastion/acl`、`GET/POST/PATCH /bastion/tickets`、`GET /bastion/history`、`GET /bastion/audit/export`、`POST /bastion/exec`、`POST /bastion/webssh/exec`（ACL 防火墙拦截 + `cwd` 保持 + 全程审计）
- **文章管理**：`GET/POST /posts`、`GET/PUT/DELETE /posts/:id`、`GET /posts/:id/revisions`、`POST /posts/:id/revisions/:revId/restore`、`POST /posts/import`、`POST /posts/import-batch`、`GET /posts/:id/export`、`GET /posts/export-all`、`POST /markdown/preview`
- **分类/专栏/标签/项目/单页/短链/书签**：`categories`、`series`、`tags`、`projects`、`pages`、`short-links`、`bookmarks`、`guestbook`
- **安全与审计**：`GET /audit/score`、`POST /audit/media-scan`、`POST /audit/media-clean`、`GET /audit/seo`、`POST /audit/seo/apply`、`GET/POST/DELETE /ip-rules`、`GET/POST/PATCH/DELETE /alerts`
- **2FA TOTP**：`GET /auth/totp/status`、`POST /auth/totp/setup`、`POST /auth/totp/enable`、`POST /auth/totp/disable`
- **备份与远程存储**：`GET/POST /backups`、`GET /backups/:name`、`POST /backups/restore`、`POST /backups/s3-test`、`POST /backups/s3-upload`
- **AI 运维副驾驶**：`GET /ai/presets`、`POST /ai/test`、`POST /ai/diagnose`、`POST /ai/assist`、`POST /ai/chat`、`GET /ai/reports`、`POST /ai/reports/generate`、`GET /ai/qa-top`、`POST /ai/action`
- **部署与设置**：`POST /tools/config-gen`、`GET/PUT /settings`、`POST /webhook/test`、`POST /smtp/test`

## 三、关键零依赖安全与算法实现细节

1. **密码哈希（`scrypt`）**：`src/security.mjs` 使用 `crypto.scryptSync` + 16 字节随机盐 + `crypto.timingSafeEqual` 恒定时间比对，杜绝时序攻击。
2. **TOTP 动态口令（RFC 6238）**：纯 `node:crypto` 实现 HMAC-SHA1 + Base32 编解码，校验时允许 ±1 个 30 秒时间窗口以容忍轻微时钟漂移。
3. **无状态算术验证码**：服务端仅用 `SESSION_SECRET` 对 `答案:过期时间` 做 HMAC 签名，零内存存储、可防跨期重放。
4. **AWS SigV4 远程上传（`src/services/s3.mjs`）**：手动构建 Canonical Request、String to Sign 与四级派生签名密钥，零 SDK 体积兼容 S3 / OSS / COS / R2 / MinIO。
5. **一致性热备份与安全恢复**：通过 SQLite `VACUUM INTO` 在线快照避免锁表；恢复前强制生成 `pre-restore-*.db` 备份并清理 `-wal`/`-shm` 后原子替换。
6. **路径防穿越（`safeJoin`）**：所有静态资源、上传图片、备份下载与孤儿清理操作均经 `path.resolve` 前缀断言。
7. **HTTP 局域网兼容复制（`window.auraCopy`）**：在 `https`/`localhost` 优先使用 `navigator.clipboard`，在 `http://<IP>` 非安全上下文下自动降级为隐藏 `textarea` + `document.execCommand('copy')`，保证全站复制按钮在所有环境可用。
8. **详细结构化访问日志（对齐 Nginx JSON / OpenTelemetry 语义）**：`access_logs` 自动平滑迁移并采集 `request_id`（同步写入响应头 `X-Request-Id`）、`host`、`protocol`、`ip`、`xff`、`method`、`path`、`query`、`url`、`status`、`bytes`、`latency_ms`、`content_type`、`referer`、`accept_lang`、`browser`、`os`、`client_type`、`ua`；后台支持查看完整 JSON 详情并导出 CSV/JSON。
9. **统一美观中文错误页（`renderErrorPage`）**：HTML `403`、`404`、`500` 页面统一使用品牌极光动效图标、渐变大号状态码、快捷导航与 `Request ID` 追踪显示。
10. **后台 7 大分组二级导航与跨模块 AI 副驾驶（v2.2）**：
    - 后台原 14 个平铺 Tab 重组为 7 大主分组 + 二级子 Tab（`#admin-subtabs`）：`概览与大屏`、`内容创作`、`堡垒与容器`、`拨测与日志`、`AI 智能中心`、`安全与备份`、`系统设置`。
    - 新增通用 AI 分析弹窗 `openAiModal(title, message, kind)`，并在容器日志、WebSSH 终端输出、访问日志异常分析、安全审计评分四大高频运维入口接入 `🤖 AI` 一键解读/分析/加固建议按钮。
    - `DEFAULT_SETTINGS` 新增 12 项可视化站点配置（幂等写入 `site_settings`）：`site.logoUrl`、`theme.codeTheme`、`site.headInject`、`blog.showReadingTime`、`blog.showSharePoster`、`blog.autoToc`、`ops.monitorIntervalSec`、`ops.containerWarnCpuPct`、`ops.containerWarnMemPct`、`bastion.defaultTimeoutSec`、`bastion.bannerText`、`security.auditRetentionDays`。
11. **AIOps 自治运维 Agent 与前台视觉重构（v2.3）**：
    - 新增 `src/services/aiAgent.mjs` 统一工具总线，注册 19 个受控运维工具（监控、错误与慢请求、拨测、容器列表/日志/重启、镜像清理、安全评分、IP 封禁/解封/规则查询、堡垒机主机、热备份、日志清理、孤儿媒体扫描、SEO 检测/自动补全、草稿箱、Webhook 测试），按 `low` / `medium` 风险等级管控并全量写入 `audit_logs`。
    - 支持 OpenAI 兼容 **Function Calling**（多轮 `tool_calls`）及增强版内置离线规则引擎 **`aura-rule-engine-v2`**（无需 API Key 即可解析中文运维意图、实时采集真实数据、生成健康评分与可一键确认的 `Action Card`）。
    - 新增 `ai.autonomyMode`（`suggest` / `semi` / `auto_low`）、`ai.autoTriage`（告警自动 AI 根因诊断）、`ai.autoHeal`（低风险自愈剧本开关）及接口 `GET /api/admin/ai/tools`、`PATCH /api/admin/ai/policy`、`GET /api/admin/ai/actions-log`。
    - 升级前台极光玻璃感 UI（Hero 快捷入口胶囊、2×2 指标卡片、文章左侧极光悬浮条、顶栏磨砂增强与响应式优化）。
12. **AI Token 用量统计与每日限额熔断**：
    - 新增 `ai_token_usage` 表记录每次外部 LLM 调用的 `prompt_tokens`、`completion_tokens`、`total_tokens`、`provider`、`model`、`feature`、`latency_ms`（若厂商未返回 `usage` 自动按中英文权重估算）。
    - 新增设置项 `ai.dailyTokenLimit`（默认 `100000`，`0` 表示不限制），在 `callLLM` 与 `runAIOpsAgent` 每次调用前校验当日额度，超限自动拦截并无缝降级为内置离线规则引擎。
    - 新增接口 `GET /api/admin/ai/usage` 并在 `PATCH /api/admin/ai/policy` 中支持实时修改 `dailyTokenLimit`；后台 `AI 智能中心` 新增用量进度条、调用明细与近 7 天趋势。
13. **多级文件夹批量导入博客（`import-batch` 增强）**：
    - 支持通过浏览器 `webkitdirectory` 选择整个多级文件夹（自动跳过 `.git`、`node_modules`、`.obsidian`、`.trash`、`__MACOSX` 及非 `.md`/`.markdown` 文件）。
    - 自动映射规则（独立模块 `src/services/importRules.mjs`，纯本地零 AI 优先，未命中再 AI/关键词兜底）：
      - 0 层（散落文件且无 Frontmatter）→ AI 兜底归类（受每日 Token 限额管控）→ 无 AI/超限则降级本地关键词规则。
      - 1 层 → 分类 = 第 1 层（勾选 `1层同建分类与专栏` 时同步建同名专栏）。
      - 2 层（如 `Linux运维全栈教程/01-Linux系统基础/00-虚拟机安装.md`）→ 分类 = `Linux运维全栈教程`，专栏 = `Linux系统基础`，`series_order = 0`。
      - 3 层及以上 → 分类 = 第 1 层，专栏 = 第 2…N 层以 ` · ` 拼接。
    - 前端提供可视化导入预览弹窗，支持切换 `按文件夹映射`、`忽略最外层根目录`、`存为草稿/立即发布` 与同名策略（`rename` / `skip` / `overwrite`），并按 20 篇分批上传且内置可视化 **极光进度条**（百分比、批次提示、新建/更新/跳过实时统计）。
14. **内容创作重构与批量操作（`POST /api/admin/posts/bulk`）**：
    - 支持 `publish` / `draft` / `archive` / `pin` / `unpin` / `set_category` / `set_series` / `delete`（批量删除强制 `confirmed: true`）并全量写入审计日志。
    - 文章管理页重构为：顶部 5 项交互式统计卡片（全部/已发布/草稿/归档/置顶）+ 关键词/状态/分类/专栏多维筛选栏 + 多选浮动批量操作栏 + 单行快捷发布/置顶切换。
15. **全模块一键删除 / 清理（`POST /api/admin/bulk-delete`）**：
    - 强制 `confirmed: true` 二次确认与 `audit_logs` 留痕，统一支持：`categories` / `series` / `tags`（`empty` 清理空项/未引用、`all` 清空全部并安全解除文章关联）、`posts`（`drafts` 清空草稿、`all` 清空全部）、`comments` / `links`（`pending` 清空待审、`all` 清空全部）、`guestbook`、`ip_rules`（`expired`/`all`）、`ai_reports`、`access_logs`。

## 四、V2.9.0 里程碑新增功能清单

- **知识库与阅读体验**：
  - `/graph/` 与 `GET /api/graph` — 双向链接 `[[标题]]` 与专栏结构交互式 SVG 知识图谱。
  - `/bookmarks/` — 浏览器本地收藏夹与教程已读/未读进度统计页。
  - `/series/:slug/print/` 与 `GET /api/series/:slug/export-md` — 专栏一键合并导出 Markdown 与打印级 PDF 电子书。
  - `POST /api/posts/:slug/quiz` — 随堂自测题生成器（AI 优先 + 离线标题规则兜底）。
- **内容创作与防误删**：
  - 回收站（软删除 `posts.deleted_at`）：`GET /api/admin/trash`、`POST /api/admin/trash/:id/restore`、`DELETE /api/admin/trash/:id`、`POST /api/admin/trash/empty`。
  - 对称目录树导出：`GET /api/admin/posts/export-tree`。
  - 定时发布：调度器自动将到期 `status='scheduled'` 文章切换为 `published`。
- **AIOps 与运维安全增强**：
  - Token 按功能模块拆分统计（`byFeature`）与 80% 阈值 Webhook 每日预警。
  - 周报趋势对比：`GET /api/admin/ai/weekly-summary`（本周 vs 上周 PV/错误/Token）。
  - SSL 证书到期监控（零依赖 `node:tls`）：`GET/POST /api/admin/ssl/domains`、`GET /api/admin/ssl/check`、`DELETE /api/admin/ssl/domains/:id`。
  - Docker Compose 常用模板库：`GET /api/admin/compose-templates`。
  - Ansible-Lite 堡垒机脚本库：`GET/POST/DELETE /api/admin/bastion/scripts`。
  - 个人 REST API Keys：`GET/POST/DELETE /api/admin/api-keys`。
  - 在线登录会话设备管理与踢下线：`GET /api/admin/sessions`、`DELETE /api/admin/sessions/:id`。
  - RBAC 多用户角色管理基础：`GET/POST/DELETE /api/admin/users`（`admin` / `ops` / `editor` / `viewer`）。
  - 评论/留言本地敏感词与蜜罐反垃圾检测：`POST /api/admin/spam/check`。

## 五、V3.0.0 自动化运维、双向同步与体验升级

- **可视化 Cron 定时任务中心**（`cron_jobs`）：支持 `daily:HH:MM` 与 `every:<秒>` 语法，后台可创建、立即执行、删除并记录耗时与输出（`GET/POST/DELETE /api/admin/cron-jobs`、`POST /api/admin/cron-jobs/:id/run`）。
- **告警维护静默窗口**（`alert_silences`）：发版或维护期间自动抑制 Webhook 告警推送（`GET/POST/DELETE /api/admin/alert-silences`）。
- **WebSSH 录像存储接口**（`bastion_recordings`）：`GET /api/admin/bastion/recordings`。
- **Obsidian 双向同步 API**（基于 `X-API-Key` 鉴权）：
  - `GET /api/sync/obsidian/pull` — 拉取全站笔记及目录路径。
  - `POST /api/sync/obsidian/push` — 推送 Markdown 并自动按 `importRules.mjs` 映射分类/专栏。
- **文章版本 Diff 对比**：`GET /api/admin/posts/:id/revisions/:revId/diff`（历史记录面板点击 `Diff 对比` 高亮查看增删行）。
- **私密专栏邀请码**：`invite_codes` 表 + `GET/POST/DELETE /api/admin/invite-codes` + `POST /api/series/:slug/verify-invite`。
- **全文检索与 `Ctrl + K` 命令面板升级**：搜索匹配标题、摘要、正文与代码块并返回高亮上下文片段；命令面板新增页面快捷跳转、深浅色切换与一键打印。
- **现代左侧边栏控制台 & 内嵌 Grafana 大屏**：
  - 后台重构为左侧固定分组侧边栏（`242px`，移动端抽屉式折叠）+ 右侧宽屏工作区（`1560px`），顶部面包屑栏提供快速刷新与前台直达。
  - `概览与大屏` 新增 **`Grafana 监控大屏`** 子视图，直接内嵌 `http://<host>:3001/d/aura-node-overview/af15993`（支持 `1h/6h/24h/7d` 时间切换、深浅色切换与 30s 自动刷新）；`monitoring/docker-compose.monitoring.yml` 已开启 `GF_SECURITY_ALLOW_EMBEDDING=true` 与匿名只读 `Viewer`。
- **菜单归位与工具箱扩充（27 合 1）**：
  - 将原 `AI 智能中心` 下的 V2.9/V3.0 折叠按钮彻底拆解为左侧边栏一级子项：`堡垒与容器`（新增 `Cron 定时任务`、`Compose 模板库`）、`拨测与日志`（新增 `SSL 证书监控`、`告警静默窗口`）、`安全与备份`（新增 `API Keys 与会话`、`RBAC 与邀请码`）。
  - 将原后台 `部署配置生成` 迁入前台 `/tools/` SRE 运维工具箱，并新增 **`kubectl 排障命令生成器`** 与 **`UFW / firewalld 防火墙规则生成`**。

## 六、V3.1.0 工程打磨版与 AI 对话 WebUI

- **AI 对话 WebUI**（`AI 智能中心 → AI 对话 WebUI`）：类 ChatGPT/OpenWebUI 双栏架构，左侧支持多会话本地持久化（新建 / 切换 / 删除），右侧支持 Markdown 渲染、代码块复制、工具调用轨迹标签、一键确认 `Action Card`、多行输入框（`Enter` 发送、`Shift + Enter` 换行）与今日 Token 用量实时徽章。
- **性能与缓存**：
  - 原生 `node:zlib` **`gzip` 响应压缩**（HTML > 1 KB 自动压缩并带 `Vary: Accept-Encoding`）。
  - HTML 响应默认 `Cache-Control: no-cache`，彻底告别旧脚本引用缓存残留。
  - `GET /api/admin/containers` 增加 **5 秒内存短缓存**（响应头 `X-Aura-Cache: HIT/MISS`）。
  - 补充 SQLite 复合索引：`idx_ai_token_date_feat`、`idx_access_date_status`、`idx_posts_series_status`。
  - `monitor.mjs` 流量统计默认过滤 `/api/health`、`/metrics`、`/api/zabbix` 探活噪音。
- **稳定性与测试**：
  - 堡垒机 WebSSH 每次执行命令自动持久化写入 **`bastion_recordings`** 录像表。
  - 调度器新增 **回收站 30 天自动彻底清理** 任务。
  - 新增零依赖 **`npm test`**（`tests/smoke.test.mjs`，使用内置 `node:test` + `node:assert`）。
- **离线规则引擎升级至 `aura-rule-engine-v3`**（`src/services/aiAgent.mjs`）：
  - 接入 **Google SRE 四大黄金信号**（含 `p50/p95/p99` 尾延迟分位计算与健康状态表格）。
  - 融合 **USE 方法** 资源饱和度诊断、**Docker 常见退出码知识库**（`0/1/2/125/126/127/137/143`）、**HTTP 状态码异常分类指南**（`400/401/403/404/429/500/502/503/504`）与扫描器路径特征识别（`.env`/`.git`/`wp-admin`/`phpmyadmin` 等）。
  - 新增 `Cron 定时任务` 与 `SSL 证书到期` 离线巡检意图。

## 七、V3.2.0 收官版

- **AI 提示词优化器**（`POST /api/admin/ai/optimize-prompt`）：支持 `ops` / `script` / `code` / `writing` 四大场景，在线 LLM 优先 + 离线结构化增强器 `enhancePromptOffline` 兜底；已在 **AI 对话 WebUI**（`✨ 优化提示词`）与 **AIOps 终端**（`✨ 提示词优化器` 弹窗）全面接入。
- **RBAC 后端写操作守卫**：`viewer` 角色严格限制为只读（仅放行 AI 对话/诊断/提示词优化）；`editor` 角色禁止操作堡垒机、容器、用户与 API Key。
- **WebSSH 命令录像可视化回放**：堡垒机 WebSSH 工具栏新增 **`🎬 录像回放`**，直观查阅历史命令、退出码与输出。
- **深色模式对比度打磨**：优化深色主题下输入框、下拉框、表格表头与折叠菜单悬浮高亮。

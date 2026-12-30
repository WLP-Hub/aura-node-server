# AURA NODE Server（光环节点 · 全栈服务端版）

自带 **AI 智能运维副驾驶（AIOps）** 的全栈个人门户与技术博客平台，采用 **零外部 npm 依赖 + Node 22 内置 SQLite（WAL 模式）** 架构，兼容 **Linux 本地 systemd** 与 **Docker Compose** 双模式一键自愈部署。

## 核心特性全景

### 1. 博客与知识库体验（CSDN + Hexo + Wiki）
- **完整文章体系**：分类、多标签、专栏/系列、置顶、私密文章密码阅读、定时发布、点赞/收藏、RSS 2.0、Sitemap XML。
- **双栏 Markdown 实时预览编辑器**：左侧编写、右侧服务端精确渲染，内置快捷工具栏与 `localStorage` 草稿自动暂存。
- **文章阅读增强**：顶部阅读进度条、粘性右侧 TOC 目录（滚动高亮）、一键复制代码、**Canvas 一键生成竖版分享海报**、**一键导出 PDF / 打印样式**（`@media print`）。
- **Markdown 与品牌视觉升级**：统一升级 `.prose` 排版（行高 `1.82`、渐变引用块、斑马纹圆角表格、行内代码高亮、图片圆角阴影），品牌 Logo 内置 **极光呼吸 + 悬浮微旋转动效**（兼容 `prefers-reduced-motion`）。
- **文档模式（Book / Wiki 视图）**：每个专栏支持 `/series/<slug>/` 左侧常驻目录树、右侧沉浸阅读。
- **版本历史一键回滚**（`post_revisions`）与 **Hexo/Markdown 批量多文件导入 + 全站 JSON 导出**。
- **互动与检索**：**评论楼中楼回复**、快捷表情、**轻量无状态算术防刷验证码**、全局 **`Ctrl+K` 快捷全文高亮搜索弹窗**。
- **独立门户页**：`/about/`（关于我 / 头衔 / 技能标签 / 开源项目卡片 / 经历时间线，全部后台可视化配置）。

### 2. AI 智能运维副驾驶（AIOps）
- **多厂商模型后台直配**：DeepSeek / OpenAI / 通义千问 / 智谱 / 本地 Ollama / 自定义 OpenAI 兼容 API，默认空配置开箱并内置 **离线规则巡检兜底**。
- **对话式运维终端**：支持多轮追问实时运行状态、异常 IP、日志与排查建议。
- **定时巡检日报 + 历史报告 + Webhook 推送**：每天按配置小时自动生成日报并留存 `ai_reports`。
- **异常流量自动告警规则**：可配单 IP 高频 / 404 扫描 / 全局 5xx 峰值阈值，支持可选自动临时封禁。
- **旧文 SEO 体检与一键回填**：自动识别缺摘要、缺标签、标题/正文过短文章，确认后一键回填。
- **站内 AI 知识问答（`/qa/`）**：附带 **引用来源文章直达卡片**，并记录热门问题 Top 20 辅助选题。

### 3. 可观测性、安全与生产工具
- **可视化统计大屏**：今日 UV、2xx/3xx/4xx/5xx 分布、24h PV 曲线、Top 10 热门页面、Top 10 异常 IP、UA/浏览器占比、慢接口 Top 5。
- **后台二次验证（2FA / TOTP）**：零依赖实现 RFC 6238 动态口令，支持绑定 Google / 微软 Authenticator。
- **安全体检评分面板**：0–100 安全健康评分与逐项加固建议。
- **死链与孤儿图片巡检**：扫描站内失效图片引用、外链与未引用孤儿文件，支持一键安全清理。
- **Nginx / Caddy / Docker Compose 配置生成器**：后台填写域名、端口、HTTPS、Cloudflare CDN 一键生成可复制配置。
- **备份与异地容灾**：在线 `VACUUM INTO` 热备份、**一键恢复（自动先生成 `pre-restore-*` 安全快照）**、每日自动备份保留策略、**零依赖 AWS SigV4 S3/OSS/COS/R2/MinIO 远程上传**。
- **通知通道**：支持通用 JSON / 飞书 / 企微 / 钉钉 Webhook，以及预留 SMTP 邮件参数可视化配置。

## 快速启动（本地开发）

环境要求：**Node.js >= 22.5.0**（无需 `npm install` 任何第三方包）。

```bash
cd aura-node-server
cp .env.example .env
npm run check
npm start
```

访问地址：
- 前台：`http://127.0.0.1:3000/`
- 专栏 Wiki 文档模式：`http://127.0.0.1:3000/series/`
- 关于我与项目：`http://127.0.0.1:3000/about/`
- 站内 AI 问答：`http://127.0.0.1:3000/qa/`
- SRE 工具箱：`http://127.0.0.1:3000/tools/`
- 管理后台：`http://127.0.0.1:3000/admin/`
- 健康检查：`http://127.0.0.1:3000/api/health`

## 目录结构

```text
aura-node-server/
├── src/
│   ├── config.mjs            # 环境变量与持久化目录管理
│   ├── db.mjs                # SQLite WAL 建表、种子数据、日志、备份与恢复
│   ├── security.mjs          # 密码哈希、会话、XSS、路径防穿越、限流、TOTP 2FA
│   ├── markdown.mjs          # Markdown 渲染、TOC、Frontmatter 解析
│   ├── server.mjs            # HTTP 路由、SSR 页面、全部公开与管理 API
│   ├── services/
│   │   ├── ai.mjs            # 多厂商 LLM、离线规则巡检、站内知识问答
│   │   ├── audit.mjs         # 安全体检评分、死链与孤儿图片巡检、SEO 体检
│   │   ├── configGen.mjs     # Nginx / Caddy / Docker Compose 配置生成器
│   │   ├── monitor.mjs       # CPU / 内存 / 磁盘 / 数据库体积监控
│   │   ├── s3.mjs            # 零依赖 AWS SigV4 S3/OSS/COS 远程备份上传
│   │   ├── scheduler.mjs     # 定时巡检日报、异常告警检测、每日自动备份
│   │   ├── stats.mjs         # 统计大屏聚合（24h 曲线/状态码/Top10/UA）
│   │   └── webhook.mjs       # 通用 / 飞书 / 企微 / 钉钉告警推送
│   └── templates/
│       └── pages.mjs         # 前台、Wiki、关于页与后台外壳 SSR 模板
├── public/                   # 品牌图标、CSS 与后台 SPA（js/admin.js）
├── data/                     # 运行时持久化目录（db / uploads / logs / backups）
├── Dockerfile
├── docker-compose.yml
├── deploy.sh                 # 双模式自愈部署脚本
├── DEPLOY.md                 # 部署指南
└── OPERATIONS.md             # 运维与二次开发手册
```

## 文档导航

- 生产部署、Nginx/Caddy 配置、S3 异地备份与排查：[DEPLOY.md](./DEPLOY.md)
- 日常运维、安全体检、监控接入（Prometheus + Grafana + Zabbix）与 `ops.sh`：[OPERATIONS.md](./OPERATIONS.md)
- 技术架构、Mermaid 架构图、18 张表设计与演进路线：[ARCHITECTURE.md](./ARCHITECTURE.md)
- 环境变量、全部路由/API 速查与零依赖核心实现细节：[DETAILS.md](./DETAILS.md)
- Zabbix 模板与触发器配置：[monitoring/zabbix-template.md](./monitoring/zabbix-template.md)
- Prometheus + Grafana + Zabbix 新手实战教程：[monitoring/TUTORIAL.md](./monitoring/TUTORIAL.md)

## 新增扩展亮点（v2.0）

- **多语言 i18n（中/英）** 与 **PWA 离线缓存（`public/sw.js`）**
- **自定义单页 CMS（`/p/:slug/`）**、**短链跳转统计（`/go/:code`）**、**访客留言板（`/guestbook/`）**、**个人运维网址导航（`/nav/`，自动把 `127.0.0.1`/`localhost` 映射为当前服务器地址）**
- **SRE 运维工具箱（`/tools/`）**：5 大模块（脚本与编排 / 监控与网关 / 网络与系统 / 编解码与安全 / 时间与文本），内置 **深色 IDE 级终端代码块与语法高亮**（左对齐、一键复制与下载），覆盖 Linux 初始化、systemd、Docker/Compose、K8s YAML、Dockerfile、SSL/Certbot 续期、SSH Config、备份脚本、Prometheus 告警、PromQL 速查、Nginx 反代、HTTP 状态码、Crontab、CIDR、Chmod、排障命令、JWT/JSON/YAML/Base64/强密码/Hash/时间戳/正则/Diff
- **后台监控联动卡片**：`GET /api/admin/monitoring/probe` 实时探测 Prometheus `:9090` 与 Grafana `:3001` 存活状态，链接动态使用 `location.hostname`
- **阅读模式增强**：一键护眼纸张模式（sepia）、字号调节（小/中/大）、宽屏专注模式、导出 PDF
- **全套监控接入**：Prometheus `/metrics`、Grafana 开箱看板 `monitoring/grafana-dashboard.json`、Zabbix `/api/zabbix`
- **双脚本体系**：`deploy.sh`（双模式自愈部署）+ `ops.sh`（日常运维与监控栈启停）
- **缓存策略**：静态资源带 `?v=` 版本号参数，Service Worker 升级为 `aura-node-v3`
- **v2.2 控制台重组与全模块 AI 赋能**：后台精简重组为 **7 大一级分组 + 二级子标签**（`概览与大屏` / `内容创作` / `堡垒与容器` / `拨测与日志` / `AI 智能中心` / `安全与备份` / `系统设置`）；容器日志、WebSSH 终端、访问日志、安全体检与文章编辑**全面接入 AI 智能辅助**；设置新增 12 项可视化参数（Logo、代码块配色、阅读时长、海报、TOC、拨测周期、容器告警阈值、WebSSH 超时与横幅、审计保留天数等）

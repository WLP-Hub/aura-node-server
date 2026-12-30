# 技术架构文档（ARCHITECTURE.md）

## 一、总体架构与设计原则

**AURA NODE Server** 采用 **零外部 npm 依赖、分层模块化、单进程高内聚** 的架构设计：
- **运行时**：Node.js >= 22.5.0（原生 ESM + 内置 `node:sqlite` WAL 模式 + 原生 `fetch` + 原生 `node:crypto`）
- **数据层**：单文件 SQLite（`data/db/aura.db`），开启 `WAL`、`foreign_keys = ON`、`busy_timeout = 5000`
- **前端层**：SSR 服务端直出 HTML + 渐进增强原生 JS（管理后台为独立 SPA `public/js/admin.js`）+ PWA `public/sw.js`
- **可观测性**：内置访问/审计日志、`GET /metrics`（Prometheus）、`GET /api/zabbix`（Zabbix HTTP Agent）、统计大屏与 AI 巡检日报

```mermaid
flowchart TD
    Client["浏览器 / 移动端 PWA / 监控采集器"] --> Proxy["Nginx / Caddy (HTTPS)"]
    Proxy --> Server["HTTP 入口层 (src/server.mjs)"]
    Server --> Security["安全与限流 (security.mjs: TOTP/IP封禁/验证码/XSS)"]
    Server --> SSR["SSR 模板层 (templates/pages.mjs)"]
    Server --> API["REST API & Admin SPA (public/js/admin.js)"]
    Server --> Metrics["监控端点 (/metrics, /api/zabbix)"]
    API --> Services["业务服务层 (src/services/*)"]
    Services --> AI["ai.mjs (多厂商 LLM + 离线兜底)"]
    Services --> Audit["audit.mjs (安全评分/死链/SEO)"]
    Services --> Stats["stats.mjs (大屏聚合)"]
    Services --> Sched["scheduler.mjs (定时巡检/告警/自动备份)"]
    Services --> S3["s3.mjs (AWS SigV4 异地容灾)"]
    Services --> Hook["webhook.mjs (飞书/企微/钉钉)"]
    Services --> DB["数据访问层 (src/db.mjs -> SQLite WAL)"]
    Server --> DB
    Metrics --> Mon["Prometheus + Grafana / Zabbix"]
```

## 二、核心数据表设计（18 张表）

| 分类 | 表名 | 职责 |
|---|---|---|
| 认证与会话 | `users`, `sessions` | 管理员账号、加盐 scrypt 密码哈希、HttpOnly 会话 Token |
| 系统配置 | `site_settings` | 全站可视化配置 KV（含 AI、Webhook、S3、SMTP、2FA、关于我） |
| 博客核心 | `categories`, `series`, `tags`, `posts`, `post_tags`, `post_revisions` | 分类、专栏/Wiki、标签、文章、多对多标签、版本历史回滚 |
| 互动与社区 | `comments`, `links`, `guestbook` | 楼中楼评论（`parent_id`）、友链、访客留言板 |
| 门户扩展 | `projects`, `custom_pages`, `short_links`, `bookmarks` | 关于页项目卡片、独立单页 CMS、短链跳转统计、运维网址导航 |
| 运维与资产 | `monitors`, `hosts`, `bastion_acl`, `bastion_tickets` | 服务 HTTP 拨测、主机资产分组、JumpServer 风格命令 ACL 与授权工单 |
| 安全与日志 | `ip_rules`, `access_logs`, `audit_logs`, `alert_rules` | IP 封禁、全量访问日志、操作审计日志、异常流量告警规则 |
| AIOps 智能 | `ai_reports`, `qa_logs` | 定时/手动 AI 巡检历史报告、站内问答记录与热门 Top 20 |

## 三、请求生命周期与分层隔离

1. **安全响应头注入**：统一附加 `X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy`。
2. **健康与监控放行**：`/api/health`、`/metrics`、`/api/zabbix` 不受 IP 封禁影响（后两者可选 `METRICS_TOKEN` 鉴权）。
3. **IP 封禁拦截**：查询 `ip_rules` 中未过期的 `block` 规则。
4. **静态资源与 uploads 托管**：通过 `safeJoin()` 严格防止目录穿越。
5. **SSR / API 分发**：公开路由直接响应，`/api/admin/*` 统一经过 `requireAuth()` 并记录 `audit_logs`。
6. **日志落库与告警**：响应结束后记录 `access_logs`（同时按天追加 `data/logs/access-YYYY-MM-DD.jsonl`），遇到 `5xx` 异步触发 Webhook 告警。

## 四、未来水平演进路径

由于业务服务层全部依赖 `db.mjs` 的语义封装，未来若需高并发或多实例集群部署，仅需：
1. 将 `src/db.mjs` 替换为 PostgreSQL 连接池实现；
2. 将 `uploads/` 挂载到共享对象存储（已有 `s3.mjs` SigV4 实现）；
3. 将 `sessions` 迁入 Redis，即可零返工完成分布式升级。

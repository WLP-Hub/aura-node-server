import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CONFIG, ensureDirectories, localDateKey, localISO } from './config.mjs';
import { hashPassword, slugify } from './security.mjs';

let dbInstance = null;

/** 默认站点可视化配置（全部可在后台表单直接修改，零改代码） */
export const DEFAULT_SETTINGS = [
  // 基础信息
  { key: 'site.title', value: 'AURA NODE', group: 'site', label: '站点英文名', type: 'text' },
  { key: 'site.titleZh', value: '光环节点', group: 'site', label: '站点中文名', type: 'text' },
  { key: 'site.author', value: 'wlp sre', group: 'site', label: '作者名称', type: 'text' },
  { key: 'site.tagline', value: '在节点之间构建系统，在字里行间沉淀思考', group: 'site', label: '站点标语', type: 'text' },
  { key: 'site.description', value: 'AURA NODE · 光环节点：自带 AI 运维副驾驶的全栈个人门户与技术博客平台。', group: 'site', label: 'SEO 描述', type: 'textarea' },
  { key: 'site.keywords', value: 'SRE,Linux,Docker,Kubernetes,DevOps,AIOps,博客', group: 'site', label: 'SEO 关键词', type: 'text' },
  { key: 'site.footerNote', value: 'AURA NODE · 光环节点 · 由全栈服务端驱动', group: 'site', label: '页脚版权说明', type: 'text' },
  { key: 'site.icp', value: '', group: 'site', label: 'ICP 备案号（可选）', type: 'text' },
  // 品牌与视觉
  { key: 'theme.accent', value: '#7680f9', group: 'theme', label: '品牌主色（HEX）', type: 'color' },
  { key: 'theme.notice', value: '欢迎来到 AURA NODE 服务端版！已接入 SQLite WAL 持久化、CSDN+Hexo 融合博客与 AI 运维副驾驶。', group: 'theme', label: '顶部公告栏（留空隐藏）', type: 'textarea' },
  { key: 'theme.noticeEnabled', value: 'true', group: 'theme', label: '启用顶部公告栏', type: 'select', options: ['true', 'false'] },
  { key: 'theme.defaultMode', value: 'auto', group: 'theme', label: '默认主题模式', type: 'select', options: ['auto', 'light', 'dark'] },
  { key: 'theme.layoutStyle', value: 'fusion', group: 'theme', label: '前台布局风格', type: 'select', options: ['fusion', 'minimal'] },
  // 社交与导航（JSON 字符串）
  {
    key: 'site.socials',
    value: JSON.stringify([
      { label: 'GitHub', url: 'https://github.com/WLP-Hub', icon: 'github' },
      { label: 'RSS', url: '/rss.xml', icon: 'rss' },
      { label: 'Email', url: 'mailto:1468946837@qq.com', icon: 'mail' },
    ]),
    group: 'nav',
    label: '社交入口（JSON 数组）',
    type: 'json',
  },
  // 博客与社区开关
  { key: 'blog.pageSize', value: '10', group: 'blog', label: '每页文章数', type: 'number' },
  { key: 'blog.allowComments', value: 'true', group: 'blog', label: '开启评论功能', type: 'select', options: ['true', 'false'] },
  { key: 'blog.commentAudit', value: 'false', group: 'blog', label: '评论需先审核后展示', type: 'select', options: ['true', 'false'] },
  { key: 'blog.allowFriendApply', value: 'true', group: 'blog', label: '允许友链自助申请', type: 'select', options: ['true', 'false'] },
  { key: 'blog.commentCaptcha', value: 'true', group: 'blog', label: '评论开启算术防刷验证码', type: 'select', options: ['true', 'false'] },
  // SMTP 邮件通知（预留可视化直配）
  { key: 'smtp.enabled', value: 'false', group: 'smtp', label: '启用 SMTP 邮件通知', type: 'select', options: ['true', 'false'] },
  { key: 'smtp.host', value: '', group: 'smtp', label: 'SMTP 服务器地址', type: 'text' },
  { key: 'smtp.port', value: '465', group: 'smtp', label: 'SMTP 端口（465/587）', type: 'number' },
  { key: 'smtp.user', value: '', group: 'smtp', label: '发件邮箱账号', type: 'text' },
  { key: 'smtp.pass', value: '', group: 'smtp', label: 'SMTP 授权码/密码', type: 'password' },
  { key: 'smtp.to', value: '', group: 'smtp', label: '站长接收通知邮箱', type: 'text' },
  // 远程对象存储备份（AWS S3 / OSS / COS / R2 / MinIO 兼容）
  { key: 's3.enabled', value: 'false', group: 's3', label: '启用远程 S3 异地备份', type: 'select', options: ['true', 'false'] },
  { key: 's3.endpoint', value: '', group: 's3', label: 'S3 Endpoint（如 https://s3.amazonaws.com）', type: 'text' },
  { key: 's3.region', value: 'auto', group: 's3', label: 'Region 区域', type: 'text' },
  { key: 's3.bucket', value: '', group: 's3', label: 'Bucket 存储桶名称', type: 'text' },
  { key: 's3.accessKey', value: '', group: 's3', label: 'Access Key ID', type: 'text' },
  { key: 's3.secretKey', value: '', group: 's3', label: 'Secret Access Key', type: 'password' },
  { key: 's3.prefix', value: 'aura-backups/', group: 's3', label: '对象前缀路径', type: 'text' },
  // 扩展可视化设置：外观细节、博客体验、监控阈值与堡垒机默认参数
  { key: 'site.logoUrl', value: '', group: 'theme', label: '自定义 Logo URL（留空使用内置动效图标）', type: 'text' },
  { key: 'theme.codeTheme', value: 'dark', group: 'theme', label: '代码块终端配色', type: 'select', options: ['dark', 'slate', 'midnight'] },
  { key: 'site.headInject', value: '', group: 'site', label: '自定义 Head HTML（如统计代码，留空禁用）', type: 'textarea' },
  { key: 'blog.showReadingTime', value: 'true', group: 'blog', label: '文章显示预计阅读时长', type: 'select', options: ['true', 'false'] },
  { key: 'blog.showSharePoster', value: 'true', group: 'blog', label: '文章显示生成分享海报按钮', type: 'select', options: ['true', 'false'] },
  { key: 'blog.autoToc', value: 'true', group: 'blog', label: '文章自动生成右侧 TOC 目录', type: 'select', options: ['true', 'false'] },
  { key: 'ops.monitorIntervalSec', value: '60', group: 'ops', label: '服务拨测周期（秒）', type: 'number' },
  { key: 'ops.containerWarnCpuPct', value: '80', group: 'ops', label: '容器 CPU 告警阈值（%）', type: 'number' },
  { key: 'ops.containerWarnMemPct', value: '85', group: 'ops', label: '容器内存告警阈值（%）', type: 'number' },
  { key: 'bastion.defaultTimeoutSec', value: '15', group: 'security', label: 'WebSSH 单命令超时（秒）', type: 'number' },
  { key: 'bastion.bannerText', value: '欢迎使用 AURA 堡垒机 WebSSH 交互终端！', group: 'security', label: 'WebSSH 登录欢迎横幅', type: 'text' },
  { key: 'security.auditRetentionDays', value: '90', group: 'security', label: '审计日志保留天数', type: 'number' },
  // AI 运维与创作配置（默认空配置开箱，内置离线规则巡检兜底）
  { key: 'ai.enabled', value: 'true', group: 'ai', label: '启用 AI 副驾驶', type: 'select', options: ['true', 'false'] },
  { key: 'ai.provider', value: 'deepseek', group: 'ai', label: 'AI 厂商预设', type: 'select', options: ['deepseek', 'openai', 'qwen', 'zhipu', 'ollama', 'custom'] },
  { key: 'ai.baseUrl', value: '', group: 'ai', label: 'API Base URL', type: 'text' },
  { key: 'ai.apiKey', value: '', group: 'ai', label: 'API Key', type: 'password' },
  { key: 'ai.model', value: '', group: 'ai', label: '模型名称', type: 'text' },
  { key: 'ai.systemPrompt', value: '你是 AURA NODE 网站的资深 SRE 运维与技术写作副驾驶，回答严谨、简洁、可执行。', group: 'ai', label: '系统提示词', type: 'textarea' },
  { key: 'ai.autonomyMode', value: 'semi', group: 'ai', label: 'AI 自治策略（suggest=仅建议 / semi=半自动确认卡 / auto_low=低风险全自动）', type: 'select', options: ['suggest', 'semi', 'auto_low'] },
  { key: 'ai.autoTriage', value: 'true', group: 'ai', label: '告警触发时自动执行 AI 根因诊断', type: 'select', options: ['true', 'false'] },
  { key: 'ai.autoHeal', value: 'false', group: 'ai', label: '启用低风险自愈剧本（高水位自动清理过期日志/快照）', type: 'select', options: ['true', 'false'] },
  { key: 'ai.dailyTokenLimit', value: '100000', group: 'ai', label: '每日最大 Token 使用上限（0 为不限制，超限自动降级离线引擎）', type: 'number' },
  // 安全与告警 Webhook
  { key: 'security.loginMaxFails', value: '5', group: 'security', label: '登录失败锁定阈值', type: 'number' },
  { key: 'webhook.enabled', value: 'false', group: 'webhook', label: '启用 Webhook 告警通知', type: 'select', options: ['true', 'false'] },
  { key: 'webhook.type', value: 'generic', group: 'webhook', label: '通知通道类型', type: 'select', options: ['generic', 'feishu', 'wecom', 'dingtalk'] },
  { key: 'webhook.url', value: '', group: 'webhook', label: 'Webhook URL', type: 'text' },
  { key: 'webhook.onError5xx', value: 'true', group: 'webhook', label: '5xx 错误自动告警', type: 'select', options: ['true', 'false'] },
  { key: 'webhook.onComment', value: 'true', group: 'webhook', label: '新评论自动通知', type: 'select', options: ['true', 'false'] },
  // 2FA 二次验证（由后台安全弹窗管理）
  { key: 'security.totpEnabled', value: 'false', group: 'security', label: '启用 2FA 动态口令登录', type: 'select', options: ['true', 'false'] },
  { key: 'security.totpSecret', value: '', group: 'security', label: '2FA TOTP 密钥（请通过顶部安全按钮绑定）', type: 'password' },
  // AIOps 定时巡检与自动备份
  { key: 'ops.reportEnabled', value: 'false', group: 'ops', label: '启用 AI 每日巡检日报', type: 'select', options: ['true', 'false'] },
  { key: 'ops.reportHour', value: '9', group: 'ops', label: '每日巡检发送时间（0-23 点）', type: 'number' },
  { key: 'ops.autoBackupEnabled', value: 'true', group: 'ops', label: '启用每日自动备份快照', type: 'select', options: ['true', 'false'] },
  { key: 'ops.autoBackupKeep', value: '7', group: 'ops', label: '自动备份保留份数', type: 'number' },
  // 关于我 / 个人门户展示
  { key: 'about.headline', value: 'SRE 工程师 · 全栈开发者 · AI 实践者', group: 'about', label: '关于我-头衔', type: 'text' },
  { key: 'about.bio', value: '热爱 Linux、容器化、Kubernetes、可观测性与自动化运维。这里记录我的技术实践、架构复盘与工具开发。', group: 'about', label: '关于我-个人简介', type: 'textarea' },
  { key: 'about.skills', value: 'Linux, Docker, Kubernetes, Prometheus, Nginx, Node.js, SQLite, Python, AIOps, CI/CD', group: 'about', label: '关于我-技能标签（逗号分隔）', type: 'text' },
  {
    key: 'about.timeline',
    value: JSON.stringify([
      { year: '2026', title: '构建 AURA NODE Server', desc: '全栈服务端门户 + SQLite WAL + AI 智能运维副驾驶上线。' },
      { year: '2025', title: '深耕云原生与自动化运维', desc: '落地可观测性告警体系、容器持久化与多环境一键部署脚本。' },
    ]),
    group: 'about',
    label: '关于我-经历时间线（JSON 数组）',
    type: 'json',
  },
];

/** 初始化 SQLite（WAL 模式）并执行幂等建表与种子数据 */
export function initDB() {
  if (dbInstance) return dbInstance;
  ensureDirectories();

  const db = new DatabaseSync(CONFIG.dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin',
      last_login_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      ip TEXT,
      ua TEXT,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS site_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      group_name TEXT NOT NULL DEFAULT 'site',
      label TEXT NOT NULL DEFAULT '',
      input_type TEXT NOT NULL DEFAULT 'text',
      options_json TEXT DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      description TEXT DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS series (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      description TEXT DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      slug TEXT UNIQUE NOT NULL
    );

    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      summary TEXT DEFAULT '',
      content_md TEXT NOT NULL DEFAULT '',
      cover_url TEXT DEFAULT '',
      category_id INTEGER,
      series_id INTEGER,
      series_order INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'published',
      is_pinned INTEGER NOT NULL DEFAULT 0,
      password_hash TEXT DEFAULT '',
      password_salt TEXT DEFAULT '',
      publish_at TEXT,
      views INTEGER NOT NULL DEFAULT 0,
      likes INTEGER NOT NULL DEFAULT 0,
      favorites INTEGER NOT NULL DEFAULT 0,
      author_id INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
      FOREIGN KEY (series_id) REFERENCES series(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS post_tags (
      post_id INTEGER NOT NULL,
      tag_id INTEGER NOT NULL,
      PRIMARY KEY (post_id, tag_id),
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS post_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      content_md TEXT NOT NULL,
      summary TEXT DEFAULT '',
      editor TEXT DEFAULT 'admin',
      created_at TEXT NOT NULL,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL,
      parent_id INTEGER,
      nickname TEXT NOT NULL,
      email TEXT DEFAULT '',
      website TEXT DEFAULT '',
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'approved',
      ip TEXT DEFAULT '',
      ua TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      description TEXT DEFAULT '',
      category TEXT NOT NULL DEFAULT '技术博客',
      status TEXT NOT NULL DEFAULT 'approved',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ip_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ip TEXT UNIQUE NOT NULL,
      rule_type TEXT NOT NULL DEFAULT 'block',
      reason TEXT DEFAULT '',
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      time TEXT NOT NULL,
      date_key TEXT NOT NULL,
      ip TEXT NOT NULL,
      method TEXT NOT NULL,
      url TEXT NOT NULL,
      status INTEGER NOT NULL,
      bytes INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      referer TEXT DEFAULT '-',
      ua TEXT DEFAULT '-'
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      time TEXT NOT NULL,
      date_key TEXT NOT NULL,
      operator TEXT NOT NULL DEFAULT '-',
      module TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'success',
      reason TEXT DEFAULT '',
      detail_json TEXT DEFAULT '{}',
      ip TEXT DEFAULT '-'
    );

    CREATE INDEX IF NOT EXISTS idx_posts_status_pub ON posts(status, publish_at);
    CREATE INDEX IF NOT EXISTS idx_access_date ON access_logs(date_key, id);
    CREATE INDEX IF NOT EXISTS idx_access_status ON access_logs(status);
    CREATE INDEX IF NOT EXISTS idx_audit_date ON audit_logs(date_key, id);
    CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, status);

    CREATE TABLE IF NOT EXISTS ai_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      report_type TEXT NOT NULL DEFAULT 'daily',
      mode TEXT NOT NULL DEFAULT 'offline',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      summary_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_token_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date_key TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      feature TEXT NOT NULL DEFAULT 'chat',
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_token_date ON ai_token_usage(date_key, id);
    CREATE INDEX IF NOT EXISTS idx_ai_token_date_feat ON ai_token_usage(date_key, feature);
    CREATE INDEX IF NOT EXISTS idx_access_date_status ON access_logs(date_key, status);
    CREATE INDEX IF NOT EXISTS idx_posts_series_status ON posts(status, series_id, series_order);

    CREATE TABLE IF NOT EXISTS alert_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      metric TEXT NOT NULL DEFAULT 'ip_rpm',
      threshold INTEGER NOT NULL DEFAULT 120,
      window_sec INTEGER NOT NULL DEFAULT 60,
      auto_block INTEGER NOT NULL DEFAULT 0,
      block_hours INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_triggered_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      url TEXT DEFAULT '',
      tags TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS qa_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'offline',
      matched_count INTEGER NOT NULL DEFAULT 0,
      ip TEXT DEFAULT '-',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_pages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      content_md TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'published',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      key_hash TEXT UNIQUE NOT NULL,
      key_prefix TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'read',
      created_by TEXT DEFAULT 'admin',
      last_used_at TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ops_scripts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ssl_domains (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      host TEXT UNIQUE NOT NULL,
      port INTEGER NOT NULL DEFAULT 443,
      note TEXT DEFAULT '',
      last_days_left INTEGER,
      last_checked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cron_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      schedule TEXT NOT NULL DEFAULT 'daily:03:00',
      action_type TEXT NOT NULL DEFAULT 'backup_db',
      payload_json TEXT DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT,
      last_status TEXT DEFAULT '',
      last_output TEXT DEFAULT '',
      last_duration_ms INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alert_silences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      reason TEXT DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bastion_recordings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      host_id INTEGER,
      host_label TEXT DEFAULT '',
      operator TEXT DEFAULT 'admin',
      command TEXT DEFAULT '',
      output TEXT DEFAULT '',
      exit_code INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invite_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      series_slug TEXT DEFAULT '',
      max_uses INTEGER NOT NULL DEFAULT 10,
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS short_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      target_url TEXT NOT NULL,
      label TEXT DEFAULT '',
      clicks INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS guestbook (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nickname TEXT NOT NULL,
      website TEXT DEFAULT '',
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'approved',
      ip TEXT DEFAULT '-',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bookmarks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_name TEXT NOT NULL DEFAULT '常用',
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      description TEXT DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS monitors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_up INTEGER DEFAULT NULL,
      last_status INTEGER DEFAULT 0,
      last_latency_ms INTEGER DEFAULT 0,
      last_checked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hosts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      ip TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 22,
      username TEXT NOT NULL DEFAULT 'root',
      group_name TEXT NOT NULL DEFAULT '默认分组',
      role TEXT DEFAULT '',
      expire_at TEXT DEFAULT '',
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bastion_acl (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      pattern TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'critical',
      action TEXT NOT NULL DEFAULT 'deny',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bastion_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      applicant TEXT NOT NULL,
      host_name TEXT NOT NULL,
      duration TEXT NOT NULL DEFAULT '4h',
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reviewer TEXT DEFAULT '',
      reviewed_at TEXT,
      created_at TEXT NOT NULL
    );
  `);

  seedDefaults(db);

  // 幂等种子：默认告警规则与示例项目
  const ruleCount = db.prepare('SELECT COUNT(*) AS c FROM alert_rules').get().c;
  if (ruleCount === 0) {
    const insRule = db.prepare(
      'INSERT INTO alert_rules (name, metric, threshold, window_sec, auto_block, block_hours, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const now = localISO();
    insRule.run('单 IP 高频请求检测', 'ip_rpm', 120, 60, 0, 1, 1, now);
    insRule.run('404 暴刷扫描告警', 'status_404_count', 30, 60, 0, 2, 1, now);
  }
  const projCount = db.prepare('SELECT COUNT(*) AS c FROM projects').get().c;
  if (projCount === 0) {
    const insProj = db.prepare(
      'INSERT INTO projects (name, description, url, tags, status, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const now = localISO();
    insProj.run('AURA NODE Server', '零依赖全栈技术博客与 AIOps 智能运维门户，支持 Docker/systemd 双模式部署。', 'https://github.com/WLP-Hub', 'Node.js,SQLite,AIOps', 'active', 1, now);
    insProj.run('WLP-Hub 静态门户', '基于 Astro 构建的轻量个人导航与知识展示站点。', 'https://wlp-hub.github.io', 'Astro,静态站点', 'active', 2, now);
  }

  // 幂等种子：自定义单页（我的装备 / 更新日志）
  const cpCount = db.prepare('SELECT COUNT(*) AS c FROM custom_pages').get().c;
  if (cpCount === 0) {
    const now = localISO();
    const insCp = db.prepare('INSERT INTO custom_pages (slug, title, content_md, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    insCp.run('uses', '我的装备与效率工具', '## 开发与运维环境\n\n- **系统**：Windows / Linux VPS\n- **容器**：Docker + Compose\n- **监控**：Prometheus + Grafana + Zabbix\n- **笔记**：Obsidian + Markdown\n', 'published', now, now);
    insCp.run('changelog', '站点更新日志', '## v2.0.0（全栈迭代）\n\n- 新增自定义单页 CMS、短链跳转统计、访客留言板\n- 新增阅读模式增强（护眼/字号/宽屏）与 PWA 离线缓存\n- 接入 Prometheus `/metrics`、Grafana 看板与 Zabbix `/api/zabbix`\n- 内置 `ops.sh` 运维脚本与完整架构/细节文档\n', 'published', now, now);
  }

  const slCount = db.prepare('SELECT COUNT(*) AS c FROM short_links').get().c;
  if (slCount === 0) {
    db.prepare('INSERT INTO short_links (code, target_url, label, clicks, created_at) VALUES (?, ?, ?, 0, ?)').run(
      'github', 'https://github.com/WLP-Hub', 'GitHub 主页', localISO()
    );
  }

  const bmCount = db.prepare('SELECT COUNT(*) AS c FROM bookmarks').get().c;
  if (bmCount === 0) {
    const now = localISO();
    const insBm = db.prepare('INSERT INTO bookmarks (group_name, title, url, description, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    insBm.run('代码与文档', 'GitHub 仓库', 'https://github.com/WLP-Hub/aura-node-server', 'AURA NODE Server 源码与 Releases', 1, now);
    insBm.run('代码与文档', 'SRE 工具箱', '/tools/', '纯本地运维脚本与计算工具', 2, now);
    insBm.run('代码与文档', 'Docker Docs', 'https://docs.docker.com/', 'Docker 官方参考文档', 3, now);
    insBm.run('代码与文档', 'Kubernetes Docs', 'https://kubernetes.io/docs/', 'K8s 官方参考文档', 4, now);
  }

  const monCount = db.prepare('SELECT COUNT(*) AS c FROM monitors').get().c;
  if (monCount === 0) {
    const now = localISO();
    const insMon = db.prepare('INSERT INTO monitors (name, url, enabled, created_at) VALUES (?, ?, 1, ?)');
    insMon.run('AURA NODE 本站健康', 'http://127.0.0.1:3000/api/health', now);
    insMon.run('Prometheus 服务', 'http://host.docker.internal:9090/-/healthy', now);
    insMon.run('Grafana 看板', 'http://host.docker.internal:3001/api/health', now);
    insMon.run('容器监控 (8081)', 'http://host.docker.internal:8081/healthz', now);
  }

  const hostCount = db.prepare('SELECT COUNT(*) AS c FROM hosts').get().c;
  if (hostCount === 0) {
    db.prepare('INSERT INTO hosts (name, ip, port, username, group_name, role, expire_at, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      '本地 Ubuntu 虚拟机', '10.0.0.112', 22, 'root', '本地环境', '主节点 · Docker · 监控栈', '永久', '部署目录 /opt/aura-node-server', localISO()
    );
  }

  const aclCount = db.prepare('SELECT COUNT(*) AS c FROM bastion_acl').get().c;
  if (aclCount === 0) {
    const now = localISO();
    const insAcl = db.prepare('INSERT INTO bastion_acl (name, pattern, level, action, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)');
    insAcl.run('禁止递归强删根目录', 'rm -rf /', 'critical', 'deny', now);
    insAcl.run('禁止关机/重启指令', 'shutdown|reboot|init 0', 'critical', 'deny', now);
    insAcl.run('禁止磁盘格式化/覆写', 'mkfs|dd if=', 'critical', 'deny', now);
    insAcl.run('高危权限变更提醒', 'chmod 777', 'warn', 'warn', now);
  }

  dbInstance = db;
  ensureAccessLogColumns(db);
  return db;
}

/** 平滑迁移：为已存在的 access_logs 与 hosts 表补齐新字段 */
function ensureAccessLogColumns(db) {
  const hostCols = new Set(db.prepare('PRAGMA table_info(hosts)').all().map((c) => c.name));
  if (!hostCols.has('group_name')) {
    db.exec("ALTER TABLE hosts ADD COLUMN group_name TEXT NOT NULL DEFAULT '默认分组';");
  }
  const postCols = new Set(db.prepare('PRAGMA table_info(posts)').all().map((c) => c.name));
  if (!postCols.has('deleted_at')) {
    db.exec("ALTER TABLE posts ADD COLUMN deleted_at TEXT DEFAULT '';");
  }
  const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  if (!userCols.has('role')) {
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin';");
  }
  const existing = new Set(db.prepare('PRAGMA table_info(access_logs)').all().map((c) => c.name));
  const extraCols = [
    ['request_id', "TEXT DEFAULT '-'"],
    ['host', "TEXT DEFAULT '-'"],
    ['protocol', "TEXT DEFAULT 'HTTP/1.1'"],
    ['path', "TEXT DEFAULT '/'"],
    ['query', "TEXT DEFAULT ''"],
    ['xff', "TEXT DEFAULT '-'"],
    ['accept_lang', "TEXT DEFAULT '-'"],
    ['content_type', "TEXT DEFAULT '-'"],
    ['browser', "TEXT DEFAULT '未知'"],
    ['os', "TEXT DEFAULT '未知'"],
    ['client_type', "TEXT DEFAULT 'Browser'"],
  ];
  for (const [col, def] of extraCols) {
    if (!existing.has(col)) {
      db.exec(`ALTER TABLE access_logs ADD COLUMN ${col} ${def};`);
    }
  }
}

export function getDB() {
  if (!dbInstance) return initDB();
  return dbInstance;
}

function seedDefaults(db) {
  const now = localISO();

  // 1. 补齐默认站点设置（幂等，不覆盖用户修改）
  const insertSetting = db.prepare(`
    INSERT OR IGNORE INTO site_settings (key, value, group_name, label, input_type, options_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const s of DEFAULT_SETTINGS) {
    insertSetting.run(s.key, s.value, s.group, s.label, s.type, JSON.stringify(s.options || []), now);
  }

  // 2. 初始化管理员账号（如果提供了 ADMIN_PASSWORD 且表为空）
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (userCount === 0 && CONFIG.defaultAdminPassword && CONFIG.defaultAdminPassword.length >= 8) {
    const { hash, salt } = hashPassword(CONFIG.defaultAdminPassword);
    db.prepare(
      'INSERT INTO users (username, password_hash, salt, role, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(CONFIG.defaultAdminUser, hash, salt, 'admin', now);
  }

  // 3. 初始分类、专栏、友链、欢迎博文（仅首次空库写入）
  const postCount = db.prepare('SELECT COUNT(*) AS c FROM posts').get().c;
  if (postCount === 0) {
    db.prepare('INSERT OR IGNORE INTO categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)').run(
      '运维架构', 'ops-arch', 'Linux、容器、网络与自动化运维实践', 1
    );
    db.prepare('INSERT OR IGNORE INTO categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)').run(
      'AI 运维', 'aiops', '大模型与智能运维副驾驶落地记录', 2
    );
    db.prepare('INSERT OR IGNORE INTO categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)').run(
      '工程随笔', 'notes', '工具打磨、代码规范与架构思考', 3
    );

    db.prepare('INSERT OR IGNORE INTO series (name, slug, description, sort_order) VALUES (?, ?, ?, ?)').run(
      'AURA NODE 实战系列', 'aura-node-series', '从零构建全栈服务端个人门户与 AIOps 平台', 1
    );

    const catOps = db.prepare('SELECT id FROM categories WHERE slug = ?').get('ops-arch')?.id;
    const catAi = db.prepare('SELECT id FROM categories WHERE slug = ?').get('aiops')?.id;
    const serId = db.prepare('SELECT id FROM series WHERE slug = ?').get('aura-node-series')?.id;

    const welcomeMd = `## 欢迎来到 AURA NODE 服务端版

这是一个基于 **Node.js 22 + SQLite (WAL)** 构建的全栈个人门户与技术博客平台，融合了 **CSDN 的专栏/互动体验** 与 **Hexo 的极简 Markdown 写作流**。

### 核心能力一览

- **双模式自愈部署**：支持 Linux 本地部署（systemd + Nginx）与 Docker Compose 容器持久化部署。
- **AI 运维副驾驶**：后台直配 DeepSeek / OpenAI / 通义千问 / 智谱 / Ollama，一键分析访问日志、异常 5xx、操作审计与服务健康巡检日报；未填 Key 时自动启用内置离线规则引擎兜底。
- **全后台可视化配置**：站点名称、品牌色、公告栏、SEO、评论开关、Webhook 告警全部在表单中修改，无需改动一行代码。
- **完备博客体系**：分类、多标签、专栏、置顶、加密文章、历史版本回滚、阅读量/点赞/收藏、楼中楼评论与 RSS/Sitemap。

\`\`\`bash
# 一键部署或自检
chmod +x deploy.sh && ./deploy.sh

# 查看健康状态
curl -s http://127.0.0.1:3000/api/health
\`\`\`

> 前往右上角「管理后台」完成初始化或登录，开启你的第一篇创作与智能巡检。`;

    const r1 = db.prepare(`
      INSERT INTO posts (slug, title, summary, content_md, category_id, series_id, series_order, status, is_pinned, publish_at, views, likes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'published', 1, ?, 128, 24, ?, ?)
    `).run(
      'welcome-to-aura-node-server',
      '欢迎使用 AURA NODE 全栈服务端版',
      '介绍 AURA NODE Server Edition 的双模式部署、CSDN+Hexo 融合博客体系与 AI 运维副驾驶能力。',
      welcomeMd,
      catAi,
      serId,
      1,
      now,
      now,
      now
    );

    const opsMd = `## 为什么选择 SQLite WAL 模式？

对于个人门户与中小流量技术博客，SQLite 启用 \`WAL\` 模式后读写互不阻塞，**单文件即可承载完整持久化**，备份只需要快照 \`./data/db/aura.db\`。

| 指标 | SQLite (WAL) | PostgreSQL |
| :--- | :--- | :--- |
| 内存占用 | 极低（无需独立 DB 进程） | 中等（需常驻容器） |
| 备份恢复 | 单文件拷贝 / 在线快照 | \`pg_dump\` / \`pg_restore\` |
| 单机迭代效率 | 极高 | 中等 |

### 生产检查清单

1. 反向代理开启 HTTPS 并设置 \`TRUST_PROXY=1\` 与 \`COOKIE_SECURE=1\`。
2. 定期通过后台「备份管理」导出快照。
3. 开启 Webhook 告警通知，及时捕获 5xx 异常与高频探测。`;

    const r2 = db.prepare(`
      INSERT INTO posts (slug, title, summary, content_md, category_id, series_id, series_order, status, is_pinned, publish_at, views, likes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'published', 0, ?, 86, 15, ?, ?)
    `).run(
      'sqlite-wal-and-production-checklist',
      'SQLite WAL 持久化与生产部署检查清单',
      '解析单机技术门户为何首选 SQLite WAL 模式，并提供上线前安全与监控检查清单。',
      opsMd,
      catOps,
      serId,
      2,
      now,
      now,
      now
    );

    for (const [postId, tagNames] of [
      [Number(r1.lastInsertRowid), ['AURA-NODE', 'AIOps', '发布说明']],
      [Number(r2.lastInsertRowid), ['SQLite', '运维', 'Docker']],
    ]) {
      setPostTags(postId, tagNames);
    }

    db.prepare('INSERT INTO links (name, url, description, category, status, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'AURA NODE 静态站', 'https://wlp-hub.github.io', 'GitHub Pages 静态门户版', '官方站点', 'approved', 1, now
    );
    db.prepare('INSERT INTO links (name, url, description, category, status, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'Brand Assets 图标库', 'https://github.com/WLP-Hub/aura-node-brand-assets', 'AURA NODE 统一品牌视觉与多端图标包', '官方站点', 'approved', 2, now
    );
    db.prepare('INSERT INTO links (name, url, description, category, status, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'Node.js 官方文档', 'https://nodejs.org/docs/latest/api/', 'Node.js 运行时与内置模块参考', '开发工具', 'approved', 3, now
    );
  }
}

/** 读取全部站点配置（key -> value） */
export function getSettingsMap() {
  const rows = getDB().prepare('SELECT key, value FROM site_settings').all();
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

/** 读取带元数据的站点配置列表（供后台表单自动渲染） */
export function getSettingsList(maskSecrets = true) {
  const rows = getDB()
    .prepare('SELECT key, value, group_name, label, input_type, options_json, updated_at FROM site_settings ORDER BY group_name, rowid')
    .all();
  return rows.map((r) => ({
    key: r.key,
    value: maskSecrets && r.input_type === 'password' && r.value ? '••••••••' : r.value,
    hasValue: Boolean(r.value),
    group: r.group_name,
    label: r.label,
    type: r.input_type,
    options: safeJsonParse(r.options_json, []),
    updatedAt: r.updated_at,
  }));
}

export function updateSettings(entries) {
  const db = getDB();
  const now = localISO();
  const stmt = db.prepare('UPDATE site_settings SET value = ?, updated_at = ? WHERE key = ?');
  const getType = db.prepare('SELECT input_type FROM site_settings WHERE key = ?');
  let updated = 0;
  for (const [key, rawVal] of Object.entries(entries || {})) {
    const meta = getType.get(key);
    if (!meta) continue;
    const val = String(rawVal ?? '');
    // 密码框如果前端传回脱敏占位符，保留原值不覆盖
    if (meta.input_type === 'password' && val === '••••••••') continue;
    stmt.run(val, now, key);
    updated++;
  }
  return updated;
}

/** 同步文章标签 */
export function setPostTags(postId, tagNames) {
  const db = getDB();
  db.prepare('DELETE FROM post_tags WHERE post_id = ?').run(postId);
  const cleanTags = [...new Set((tagNames || []).map((t) => String(t).trim()).filter(Boolean))].slice(0, 12);
  const findTag = db.prepare('SELECT id FROM tags WHERE name = ?');
  const insTag = db.prepare('INSERT OR IGNORE INTO tags (name, slug) VALUES (?, ?)');
  const link = db.prepare('INSERT OR IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)');

  for (const name of cleanTags) {
    insTag.run(name, slugify(name));
    const tag = findTag.get(name);
    if (tag) link.run(postId, tag.id);
  }
}

/** 获取某篇文章的标签列表 */
export function getPostTags(postId) {
  return getDB()
    .prepare('SELECT t.id, t.name, t.slug FROM tags t JOIN post_tags pt ON pt.tag_id = t.id WHERE pt.post_id = ? ORDER BY t.name')
    .all(postId);
}

/** 写入详细结构化访问日志（SQLite + 按日 JSONL 文件双写，对齐 Nginx/OTel 规范） */
export function recordAccessLog(entry) {
  try {
    const db = getDB();
    const date = new Date();
    const time = localISO(date);
    const dateKey = localDateKey(date);
    const row = {
      time,
      date_key: dateKey,
      request_id: entry.requestId || '-',
      host: entry.host || '-',
      protocol: entry.protocol || 'HTTP/1.1',
      ip: entry.ip,
      xff: entry.xff || '-',
      method: entry.method,
      path: entry.path || '/',
      query: entry.query || '',
      url: entry.url,
      status: entry.status,
      bytes: entry.bytes || 0,
      latency_ms: entry.latencyMs || 0,
      content_type: entry.contentType || '-',
      referer: entry.referer || '-',
      accept_lang: entry.acceptLang || '-',
      browser: entry.browser || '未知',
      os: entry.os || '未知',
      client_type: entry.clientType || 'Browser',
      ua: entry.ua || '-',
    };
    db.prepare(`
      INSERT INTO access_logs (
        time, date_key, request_id, host, protocol, ip, xff, method, path, query, url,
        status, bytes, latency_ms, content_type, referer, accept_lang, browser, os, client_type, ua
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.time, row.date_key, row.request_id, row.host, row.protocol, row.ip, row.xff,
      row.method, row.path, row.query, row.url, row.status, row.bytes, row.latency_ms,
      row.content_type, row.referer, row.accept_lang, row.browser, row.os, row.client_type, row.ua
    );
    fs.appendFile(path.join(CONFIG.dirs.logs, `access-${dateKey}.jsonl`), JSON.stringify(row) + '\n', () => {});
  } catch (err) {
    console.error('[access-log] 写入失败:', err.message);
  }
}

/** 写入操作审计日志（SQLite + 按日 JSONL 文件双写） */
export function recordAuditLog({ operator = '-', module = 'system', action, status = 'success', reason = '', detail = {}, ip = '-' }) {
  try {
    const db = getDB();
    const date = new Date();
    const time = localISO(date);
    const dateKey = localDateKey(date);
    const detailJson = JSON.stringify(detail ?? {});
    db.prepare(`
      INSERT INTO audit_logs (time, date_key, operator, module, action, status, reason, detail_json, ip)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(time, dateKey, operator, module, action, status, String(reason || ''), detailJson, ip);
    const line = JSON.stringify({ time, operator, module, action, status, reason, detail, ip });
    fs.appendFile(path.join(CONFIG.dirs.logs, `audit-${dateKey}.jsonl`), line + '\n', () => {});
  } catch (err) {
    console.error('[audit-log] 写入失败:', err.message);
  }
}

/** 清理超期访问日志与审计日志（防止长期运行撑爆磁盘） */
export function pruneOldLogs(days = CONFIG.logRetentionDays) {
  const cutoffDate = new Date(Date.now() - Math.max(1, days) * 864e5);
  const cutoffKey = localDateKey(cutoffDate);
  const accRes = getDB().prepare('DELETE FROM access_logs WHERE date_key < ?').run(cutoffKey);
  const audRes = getDB().prepare('DELETE FROM audit_logs WHERE date_key < ?').run(cutoffKey);
  const accessDeleted = Number(accRes.changes || 0);
  const auditDeleted = Number(audRes.changes || 0);
  return { deletedRows: accessDeleted + auditDeleted, accessDeleted, auditDeleted, cutoffKey };
}

/** 创建 SQLite 在线备份快照 */
export function createBackupSnapshot(prefix = 'aura-backup') {
  ensureDirectories();
  const stamp = localISO().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `${prefix}-${stamp}.db`;
  const targetPath = path.join(CONFIG.dirs.backups, fileName);
  // 通过 VACUUM INTO 实现一致性热备份，不阻塞在线读写
  const escaped = targetPath.replace(/'/g, "''");
  getDB().exec(`VACUUM INTO '${escaped}';`);
  const stat = fs.statSync(targetPath);
  return { fileName, name: fileName, size: stat.size, sizeBytes: stat.size, path: targetPath, createdAt: localISO() };
}

export function listBackups() {
  ensureDirectories();
  return fs
    .readdirSync(CONFIG.dirs.backups)
    .filter((f) => f.endsWith('.db'))
    .map((f) => {
      const full = path.join(CONFIG.dirs.backups, f);
      const st = fs.statSync(full);
      return { fileName: f, name: f, size: st.size, sizeBytes: st.size, mtime: localISO(st.mtime) };
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime));
}

/** 清理多余备份快照，仅保留最新 keep 份 */
export function pruneOldBackups(keep = 7) {
  const safeKeep = Math.max(1, Number(keep) || 7);
  const all = listBackups();
  let removed = 0;
  for (const item of all.slice(safeKeep)) {
    try {
      fs.unlinkSync(path.join(CONFIG.dirs.backups, item.fileName));
      removed += 1;
    } catch {
      // ignore
    }
  }
  return { removed, kept: Math.min(all.length, safeKeep) };
}

/** 安全从快照恢复数据库（恢复前先自动创建一份 pre-restore 备份） */
export function restoreBackupSnapshot(fileName) {
  if (!/^[a-zA-Z0-9._-]+\.db$/.test(fileName)) {
    throw new Error('非法的备份文件名');
  }
  const sourcePath = path.join(CONFIG.dirs.backups, fileName);
  if (!fs.existsSync(sourcePath)) {
    throw new Error('备份文件不存在');
  }
  // 恢复前强制保留当前状态快照
  const safety = createBackupSnapshot('pre-restore');
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    dbInstance = null;
  }
  // 清理 WAL/SHM 后原子覆盖主库文件
  for (const suffix of ['-wal', '-shm']) {
    const side = CONFIG.dbPath + suffix;
    if (fs.existsSync(side)) {
      try { fs.unlinkSync(side); } catch { /* ignore */ }
    }
  }
  fs.copyFileSync(sourcePath, CONFIG.dbPath);
  initDB();
  return { restoredFrom: fileName, safetyBackup: safety.fileName };
}

export function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

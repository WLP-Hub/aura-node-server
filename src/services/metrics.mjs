import { getDB } from '../db.mjs';
import { localDateKey } from '../config.mjs';
import { getSystemStatus } from './monitor.mjs';

/** 收集 Prometheus 与 Zabbix 通用实时指标快照 */
export function collectMetricsSnapshot() {
  const db = getDB();
  const sys = getSystemStatus();
  const today = localDateKey();

  const postsTotal = db.prepare('SELECT COUNT(*) AS c FROM posts').get().c;
  const postsPublished = db.prepare("SELECT COUNT(*) AS c FROM posts WHERE status = 'published'").get().c;
  const commentsTotal = db.prepare('SELECT COUNT(*) AS c FROM comments').get().c;
  const guestbookTotal = db.prepare('SELECT COUNT(*) AS c FROM guestbook').get().c;
  const totalRequests = db.prepare('SELECT COUNT(*) AS c FROM access_logs').get().c;
  const totalErrors = db.prepare('SELECT COUNT(*) AS c FROM access_logs WHERE status >= 400').get().c;
  const todayPV = db.prepare('SELECT COUNT(*) AS c FROM access_logs WHERE date_key = ?').get(today).c;
  const todayErrors = db.prepare('SELECT COUNT(*) AS c FROM access_logs WHERE date_key = ? AND status >= 400').get(today).c;
  const blockedIps = db.prepare("SELECT COUNT(*) AS c FROM ip_rules WHERE rule_type = 'block'").get().c;

  const sysTotalBytes = Math.round(Number(sys.memory?.systemTotalMB || 0) * 1024 * 1024);
  const sysUsedPct = Number(sys.memory?.systemUsedPct || 0);
  const sysFreeBytes = Math.max(0, Math.round(sysTotalBytes * (1 - sysUsedPct / 100)));

  return {
    up: 1,
    uptime_seconds: Math.floor(Number(sys.uptimeSec || process.uptime())),
    memory_rss_bytes: Math.round(Number(sys.memory?.rssMB || 0) * 1024 * 1024),
    memory_used_percent: sysUsedPct,
    memory_free_bytes: sysFreeBytes,
    cpu_cores: Number(sys.cpus || 1),
    cpu_load_1m: Number(sys.loadAvg?.[0] || 0),
    db_size_bytes: Math.round(Number(sys.storage?.dbSizeKB || 0) * 1024),
    posts_total: Number(postsTotal || 0),
    posts_published: Number(postsPublished || 0),
    comments_total: Number(commentsTotal || 0),
    guestbook_total: Number(guestbookTotal || 0),
    requests_total: Number(totalRequests || 0),
    errors_total: Number(totalErrors || 0),
    today_pv: Number(todayPV || 0),
    today_errors: Number(todayErrors || 0),
    blocked_ips: Number(blockedIps || 0),
  };
}

/** 生成标准 Prometheus 暴露格式文本 */
export function renderPrometheusMetrics() {
  const m = collectMetricsSnapshot();
  const lines = [
    '# HELP aura_up 服务存活状态 (1=up)',
    '# TYPE aura_up gauge',
    `aura_up ${m.up}`,
    '# HELP aura_process_uptime_seconds 进程运行时长（秒）',
    '# TYPE aura_process_uptime_seconds gauge',
    `aura_process_uptime_seconds ${m.uptime_seconds}`,
    '# HELP aura_process_resident_memory_bytes Node.js 常驻内存 RSS（字节）',
    '# TYPE aura_process_resident_memory_bytes gauge',
    `aura_process_resident_memory_bytes ${m.memory_rss_bytes}`,
    '# HELP aura_memory_used_percent 系统内存使用率（%）',
    '# TYPE aura_memory_used_percent gauge',
    `aura_memory_used_percent ${m.memory_used_percent}`,
    '# HELP aura_cpu_load_1m 系统 1 分钟平均负载',
    '# TYPE aura_cpu_load_1m gauge',
    `aura_cpu_load_1m ${m.cpu_load_1m}`,
    '# HELP aura_db_size_bytes SQLite 数据库文件体积（字节）',
    '# TYPE aura_db_size_bytes gauge',
    `aura_db_size_bytes ${m.db_size_bytes}`,
    '# HELP aura_posts_total 文章总数',
    '# TYPE aura_posts_total gauge',
    `aura_posts_total ${m.posts_total}`,
    '# HELP aura_posts_published 已发布文章数',
    '# TYPE aura_posts_published gauge',
    `aura_posts_published ${m.posts_published}`,
    '# HELP aura_comments_total 评论总数',
    '# TYPE aura_comments_total gauge',
    `aura_comments_total ${m.comments_total}`,
    '# HELP aura_guestbook_total 访客留言总数',
    '# TYPE aura_guestbook_total gauge',
    `aura_guestbook_total ${m.guestbook_total}`,
    '# HELP aura_requests_total 累计记录请求数',
    '# TYPE aura_requests_total counter',
    `aura_requests_total ${m.requests_total}`,
    '# HELP aura_errors_total 累计 4xx/5xx 错误请求数',
    '# TYPE aura_errors_total counter',
    `aura_errors_total ${m.errors_total}`,
    '# HELP aura_today_pv 今日访问量 PV',
    '# TYPE aura_today_pv gauge',
    `aura_today_pv ${m.today_pv}`,
    '# HELP aura_today_errors 今日错误请求数',
    '# TYPE aura_today_errors gauge',
    `aura_today_errors ${m.today_errors}`,
    '# HELP aura_blocked_ips 当前封禁 IP 数',
    '# TYPE aura_blocked_ips gauge',
    `aura_blocked_ips ${m.blocked_ips}`,
  ];
  return lines.join('\n') + '\n';
}

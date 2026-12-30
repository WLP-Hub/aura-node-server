import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG, localDateKey } from '../config.mjs';
import { getDB } from '../db.mjs';

const STARTED_AT = Date.now();
const recentTimestamps = [];

/** 记录一次请求时间戳用于计算近 60s QPS */
export function markRequest() {
  const now = Date.now();
  recentTimestamps.push(now);
  const cutoff = now - 60000;
  while (recentTimestamps.length && recentTimestamps[0] < cutoff) {
    recentTimestamps.shift();
  }
}

function getFileSizeSafe(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function getDirSizeSafe(dirPath) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) total += getDirSizeSafe(full);
      else total += getFileSizeSafe(full);
    }
  } catch {
    return 0;
  }
  return total;
}

/** 采集完整的服务健康状态与今日流量统计 */
export function getSystemStatus() {
  const db = getDB();
  const today = localDateKey();
  const mem = process.memoryUsage();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();

  const todayStats = db
    .prepare(`
      SELECT
        COUNT(*) AS pv,
        COUNT(DISTINCT ip) AS uv,
        COALESCE(SUM(bytes), 0) AS bytes,
        COALESCE(ROUND(AVG(latency_ms), 1), 0) AS avgLatency,
        COALESCE(SUM(CASE WHEN status >= 500 THEN 1 ELSE 0 END), 0) AS err5xx,
        COALESCE(SUM(CASE WHEN status >= 400 AND status < 500 THEN 1 ELSE 0 END), 0) AS err4xx
      FROM access_logs
      WHERE date_key = ? AND path NOT IN ('/api/health', '/metrics', '/api/zabbix')
    `)
    .get(today);

  const postStats = db
    .prepare(`
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END), 0) AS published,
        COALESCE(SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END), 0) AS draft,
        COALESCE(SUM(views), 0) AS views,
        COALESCE(SUM(likes), 0) AS likes
      FROM posts
    `)
    .get();

  const commentPending = db.prepare("SELECT COUNT(*) AS c FROM comments WHERE status = 'pending'").get().c;
  const linksPending = db.prepare("SELECT COUNT(*) AS c FROM links WHERE status = 'pending'").get().c;
  const auditFailures = db
    .prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE date_key = ? AND status = 'failure'")
    .get(today).c;

  const topPaths = db
    .prepare(`
      SELECT url, COUNT(*) AS hits, ROUND(AVG(latency_ms), 1) AS avg_ms
      FROM access_logs
      WHERE date_key = ? AND path NOT IN ('/api/health', '/metrics', '/api/zabbix')
        AND url NOT LIKE '/css/%' AND url NOT LIKE '/js/%' AND url NOT LIKE '/favicon%'
      GROUP BY url
      ORDER BY hits DESC
      LIMIT 8
    `)
    .all(today);

  const topIPs = db
    .prepare(`
      SELECT ip, COUNT(*) AS hits,
        SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS errors
      FROM access_logs
      WHERE date_key = ? AND path NOT IN ('/api/health', '/metrics', '/api/zabbix')
      GROUP BY ip
      ORDER BY hits DESC
      LIMIT 8
    `)
    .all(today);

  const cutoff = Date.now() - 60000;
  const rpm = recentTimestamps.filter((t) => t >= cutoff).length;
  const upSec = Math.floor((Date.now() - STARTED_AT) / 1000);
  const upD = Math.floor(upSec / 86400);
  const upH = Math.floor((upSec % 86400) / 3600);
  const upM = Math.floor((upSec % 3600) / 60);
  const upS = upSec % 60;
  const uptimeText = `${upD ? upD + '天 ' : ''}${upH ? upH + '时 ' : ''}${upM ? upM + '分 ' : ''}${upS}秒`;

  let disk = { totalGB: 0, freeGB: 0, usedPct: 0 };
  try {
    const sf = fs.statfsSync(CONFIG.dirs.data);
    const total = Number(sf.blocks) * Number(sf.bsize);
    const free = Number(sf.bavail) * Number(sf.bsize);
    if (total > 0) {
      disk = {
        totalGB: Number((total / 1073741824).toFixed(1)),
        freeGB: Number((free / 1073741824).toFixed(1)),
        usedPct: Number((((total - free) / total) * 100).toFixed(1)),
      };
    }
  } catch {
    // ignore
  }

  return {
    ok: true,
    version: '2.1.0',
    uptimeSec: upSec,
    uptimeText,
    nodeVersion: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    hostname: os.hostname(),
    disk,
    cpus: os.cpus().length,
    loadAvg: os.loadavg().map((n) => Number(n.toFixed(2))),
    memory: {
      rssMB: Number((mem.rss / 1048576).toFixed(1)),
      heapUsedMB: Number((mem.heapUsed / 1048576).toFixed(1)),
      systemTotalMB: Math.round(totalMem / 1048576),
      systemUsedPct: Number((((totalMem - freeMem) / totalMem) * 100).toFixed(1)),
    },
    storage: {
      dbSizeKB: Number((getFileSizeSafe(CONFIG.dbPath) / 1024).toFixed(1)),
      uploadsSizeMB: Number((getDirSizeSafe(CONFIG.dirs.uploads) / 1048576).toFixed(2)),
      logsSizeMB: Number((getDirSizeSafe(CONFIG.dirs.logs) / 1048576).toFixed(2)),
      backupsSizeMB: Number((getDirSizeSafe(CONFIG.dirs.backups) / 1048576).toFixed(2)),
    },
    traffic: {
      date: today,
      pv: todayStats.pv,
      uv: todayStats.uv,
      bytes: todayStats.bytes,
      avgLatencyMs: todayStats.avgLatency,
      err4xx: todayStats.err4xx,
      err5xx: todayStats.err5xx,
      rpm,
      qps: Number((rpm / 60).toFixed(2)),
    },
    content: {
      totalPosts: postStats.total,
      publishedPosts: postStats.published,
      draftPosts: postStats.draft,
      totalViews: postStats.views,
      totalLikes: postStats.likes,
      pendingComments: commentPending,
      pendingLinks: linksPending,
      todayAuditFailures: auditFailures,
    },
    topPaths,
    topIPs,
  };
}

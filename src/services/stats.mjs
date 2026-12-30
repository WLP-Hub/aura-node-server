import { getDB } from '../db.mjs';
import { localDateKey } from '../config.mjs';

function classifyBrowser(ua) {
  const s = String(ua || '').toLowerCase();
  if (!s || s === '-') return '未知';
  if (s.includes('bot') || s.includes('spider') || s.includes('crawl') || s.includes('curl') || s.includes('python')) return 'Bot/脚本';
  if (s.includes('edg/')) return 'Edge';
  if (s.includes('chrome/')) return 'Chrome';
  if (s.includes('firefox/')) return 'Firefox';
  if (s.includes('safari/') && !s.includes('chrome/')) return 'Safari';
  return '其他';
}

/** 聚合可视化统计大屏数据（零依赖 SQL 聚合） */
export function getDashboardStats() {
  const db = getDB();
  const today = localDateKey();

  // 近 24 小时每小时 PV 与错误数
  const cutoff24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 13);
  const rawHours = db
    .prepare(
      `SELECT substr(time, 1, 13) AS hour_key,
              COUNT(*) AS pv,
              SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS errs,
              ROUND(AVG(latency_ms), 1) AS avg_ms
       FROM access_logs
       WHERE substr(time, 1, 13) >= ?
       GROUP BY hour_key
       ORDER BY hour_key ASC`
    )
    .all(cutoff24h);

  // 状态码分布
  const statusBuckets = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status >= 200 AND status < 300 THEN 1 ELSE 0 END) AS s2xx,
         SUM(CASE WHEN status >= 300 AND status < 400 THEN 1 ELSE 0 END) AS s3xx,
         SUM(CASE WHEN status >= 400 AND status < 500 THEN 1 ELSE 0 END) AS s4xx,
         SUM(CASE WHEN status >= 500 THEN 1 ELSE 0 END) AS s5xx
       FROM access_logs
       WHERE date_key = ?`
    )
    .get(today) || { s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0 };

  // Top 10 热门页面
  const topPages = db
    .prepare(
      `SELECT url, COUNT(*) AS hits, ROUND(AVG(latency_ms), 1) AS avg_ms
       FROM access_logs
       WHERE url NOT LIKE '/api/admin/%' AND url NOT LIKE '/api/health%'
       GROUP BY url
       ORDER BY hits DESC
       LIMIT 10`
    )
    .all();

  // Top 10 异常 IP（按 4xx/5xx 次数排序）
  const topErrorIps = db
    .prepare(
      `SELECT ip,
              COUNT(*) AS total,
              SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS errs
       FROM access_logs
       GROUP BY ip
       HAVING errs > 0
       ORDER BY errs DESC, total DESC
       LIMIT 10`
    )
    .all();

  // 慢接口 Top 5
  const slowUrls = db
    .prepare(
      `SELECT url, MAX(latency_ms) AS max_ms, ROUND(AVG(latency_ms), 1) AS avg_ms, COUNT(*) AS hits
       FROM access_logs
       GROUP BY url
       ORDER BY avg_ms DESC
       LIMIT 5`
    )
    .all();

  // 浏览器/UA 占比（采样最近 1000 条）
  const uaRows = db.prepare('SELECT ua FROM access_logs ORDER BY id DESC LIMIT 1000').all();
  const uaMap = {};
  for (const r of uaRows) {
    const label = classifyBrowser(r.ua);
    uaMap[label] = (uaMap[label] || 0) + 1;
  }
  const browsers = Object.entries(uaMap)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  const uniqueIpToday = db.prepare('SELECT COUNT(DISTINCT ip) AS c FROM access_logs WHERE date_key = ?').get(today).c;

  return {
    today,
    uniqueIpToday,
    hourly: rawHours,
    statusDist: {
      '2xx': Number(statusBuckets.s2xx || 0),
      '3xx': Number(statusBuckets.s3xx || 0),
      '4xx': Number(statusBuckets.s4xx || 0),
      '5xx': Number(statusBuckets.s5xx || 0),
    },
    topPages,
    topErrorIps,
    slowUrls,
    browsers,
  };
}
